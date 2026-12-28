'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { createConnectionLog } = require('../desktop/connection-log.cjs')
const { createConnections } = require('../desktop/connections.cjs')
const { createStore } = require('../desktop/store.cjs')
const { ConnectionError } = require('../desktop/ssh.cjs')

test('renderer distinguishes remote HTTP errors, timeouts, interrupted reads and closed routes', async (t) => {
  const { remote } = await import('../renderer/api.mjs')
  globalThis.location = { origin: 'http://127.0.0.1' }
  t.after(() => delete globalThis.location)
  const api = remote('/private', 'route')
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ data: { message: '模型配置无效' } }, { status: 400 }),
  )
  await assert.rejects(api('/config'), { status: 400, message: /HTTP 400.*模型配置无效/ })
  fetch.mock.mockImplementation(async () => {
    throw new DOMException('private', 'TimeoutError')
  })
  await assert.rejects(api('/path'), /响应超时/)
  fetch.mock.mockImplementation(async () => ({
    text: async () => {
      throw Error('private')
    },
  }))
  await assert.rejects(api('/path'), /响应读取中断/)
  await assert.rejects(remote('', '')('/path'), /连接已断开/)
})

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'align-log-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const problem = { id: 'one', stage: 'events', reason: 'HTTP_503', message: '服务暂不可用' }

test('connection log bounds history, combines bursts, persists and clears host records', (t) => {
  const dir = temporary(t)
  let updates = 0
  const log = createConnectionLog(dir, () => updates++)
  for (let i = 0; i < 302; i++) log.record({ id: 'two', stage: 'connection', message: '尝试 ' + i })
  log.record({ ...problem, headers: 'PRIVATE', route: 'PRIVATE', body: 'PRIVATE' })
  log.record(problem)
  log.flush()
  assert.equal(updates, 1)
  const file = path.join(dir, 'connection-log.json')
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /PRIVATE/)
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const next = createConnectionLog(dir)
  const { entries } = next.read()
  assert.equal(entries.length, 300)
  assert.equal(entries[0].message, '尝试 3')
  assert.equal(entries.at(-1).count, 2)
  next.clear('two')
  assert.deepEqual(createConnectionLog(dir).read().entries, [entries.at(-1)])
  next.record(problem)
  next.clear()
  next.flush()
  assert.deepEqual(createConnectionLog(dir).read().entries, [])
})

test('a corrupt or unwritable log retains new in-memory diagnostics without throwing', (t) => {
  const dir = temporary(t)
  const file = path.join(dir, 'connection-log.json')
  fs.writeFileSync(file, '{broken')
  const log = createConnectionLog(dir)
  assert.match(log.read().warning, /读取/)
  fs.mkdirSync(file + '.tmp')
  log.record(problem)
  log.flush()
  assert.match(log.read().warning, /写入/)
  assert.equal(log.read().entries[0].message, problem.message)
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken')
})

const profile = {
  host: 'secret.example',
  user: 'private-user',
  sshPort: 2222,
  prefix: '/private/bin',
}
const target = {
  origin: 'http://127.0.0.1:49155',
  headers: { authorization: 'PRIVATE' },
  port: 4278,
  version: '1.19.6-private',
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'align-log-'))
  const store = createStore(dir)
  const log = createConnectionLog(dir)
  const ssh = new EventEmitter()
  ssh.connect = async () => target
  ssh.disconnect = async () => {}
  const pool = createConnections({
    store,
    createSSH: () => ssh,
    record: log.record,
    status: () => {},
    confirm: async () => ({ response: 1 }),
  })
  t.after(async () => {
    await pool.close()
    log.flush()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { dir, store, log, ssh, pool }
}

test('failed first connections have a log ID but do not save profiles or arbitrary error text', async (t) => {
  const { dir, store, log, ssh, pool } = setup(t)
  ssh.connect = async () => {
    ssh.emit('stage', { stage: 'discovery' })
    ssh.emit('stage', { stage: 'health', port: 4567 })
    throw new ConnectionError('HEALTH_AUTH', '健康检查被拒绝（HTTP 401）', 'health')
  }
  const failed = await pool.connect(profile)
  assert.match(failed.error, /HTTP 401/)
  const entries = log.read().entries
  assert.deepEqual(
    entries.map((item) => item.stage),
    ['connection', 'discovery', 'health', 'health'],
  )
  assert.ok(entries.every((item) => item.id === failed.logID && item.sshPort === 2222))
  assert.equal(entries.at(-1).reason, 'HEALTH_AUTH')
  assert.equal(entries.at(-1).port, 4567)
  ssh.connect = async () => {
    throw Error('远端命令 PRIVATE')
  }
  const unknown = await pool.connect(profile)
  assert.doesNotMatch(unknown.error, /PRIVATE/)
  assert.notEqual(unknown.logID, failed.logID)
  const invalid = await pool.connect({ ...profile, port: 'PRIVATE' })
  assert.match(invalid.error, /端口/)
  assert.equal(entries.at(-1).reason, 'INVALID_PROFILE')
  assert.deepEqual(store.read().profiles, [])
  log.flush()
  assert.doesNotMatch(
    fs.readFileSync(path.join(dir, 'connection-log.json'), 'utf8'),
    /secret|private/i,
  )
})

test('loss and all four retries preserve the original and final causes and allow manual recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { log, ssh, pool } = setup(t)
  const { id } = await pool.connect(profile)
  const host = pool.get(id)
  const route = host.state.route
  let calls = 0
  ssh.connect = async () => {
    calls++
    throw new ConnectionError('SSH_AUTH', 'SSH 认证失败', 'tunnel')
  }
  ssh.emit('offline', new ConnectionError('HEALTH_HTTP', '健康检查失败（HTTP 503）', 'monitor'))
  assert.match(host.state.cause, /HTTP 503/)
  for (const delay of [1000, 2000, 4000, 8000]) {
    assert.equal(host.state.phase, 'reconnecting')
    t.mock.timers.tick(delay)
    await new Promise(setImmediate)
  }
  assert.equal(calls, 4)
  assert.equal(host.state.phase, 'offline')
  assert.match(host.state.error, /4 次.*SSH 认证失败/)
  const entries = log.read().entries
  assert.deepEqual(
    entries.filter((item) => item.reason).map((item) => item.reason),
    ['HEALTH_HTTP', 'SSH_AUTH', 'SSH_AUTH', 'SSH_AUTH', 'SSH_AUTH'],
  )
  assert.doesNotMatch(JSON.stringify(entries), /private|secret|49155/i)
  assert.ok(!JSON.stringify(entries).includes(route))
  ssh.connect = async () => target
  await pool.connect({ id })
  assert.equal(host.state.phase, 'online')
  assert.notEqual(host.state.route, route)
  assert.equal(host.state.error, undefined)
})

test('service failures survive a successful automatic reattachment', async (t) => {
  const { log, ssh, pool } = setup(t)
  const { id } = await pool.connect(profile)
  const host = pool.get(id)
  ssh.stopService = async () => {
    throw new ConnectionError('STOP_FAILED', '无法核实进程', 'stop')
  }
  const result = await pool.service({ action: 'restart', id, route: host.state.route })
  assert.equal(result.error, '无法核实进程')
  assert.equal(host.state.phase, 'online')
  assert.ok(log.read().entries.some((item) => item.reason === 'STOP_FAILED' && item.id === id))
})

test('a saved profile keeps validation errors but not discovery of a different service', async (t) => {
  const { dir, log, pool, store, ssh } = setup(t)
  const saved = store.remember(store.prepare({ ...profile, port: 4096 }).profile)
  const invalid = await pool.connect({ ...saved, port: 'invalid' })
  assert.equal(invalid.logID, saved.id)
  ssh.connect = async () => {
    ssh.emit('stage', { stage: 'discovery' })
    log.flush()
    return target
  }
  const { id } = await pool.connect({ ...saved, port: '' })
  assert.notEqual(id, saved.id)
  log.flush()
  const { entries } = createConnectionLog(dir).read()
  assert.equal(entries[0].id, saved.id)
  assert.equal(entries[0].reason, 'INVALID_PROFILE')
  assert.deepEqual(
    entries.slice(1).map((item) => item.id),
    [id, id, id],
  )
})

test('a blocked reload explains why and never writes project or session identifiers', async (t) => {
  const { log, store, pool } = setup(t)
  const { id } = await pool.connect(profile)
  const directory = '/private-project'
  store.workspace(id, { directory, projects: [directory] })
  const host = pool.get(id)
  host.gateway.pluginRequest = async (_, route) =>
    ({
      '/path': { directory },
      '/session/status': { 'private-session': { type: 'busy' } },
      '/pty': [],
    })[route]
  const result = await pool.service({ action: 'reload', id, route: host.state.route, directory })
  const item = log.read().entries.at(-1)
  assert.equal(item.reason, 'SERVICE_CHECK')
  assert.equal(item.message, result.error)
  assert.match(item.message, /有会话正在执行任务/)
  assert.doesNotMatch(JSON.stringify(item), /private/)
})
