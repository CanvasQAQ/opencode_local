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
  fetch.mock.mockImplementation(async () =>
    Response.json({ error: { code: 'ENOSPC', message: 'private' } }, { status: 500 }),
  )
  await assert.rejects(
    api('/session/private/prompt_async', { method: 'POST', body: { text: 'private' } }),
    (error) => {
      assert.equal(error.status, 500)
      assert.match(error.message, /发送消息.*HTTP 500.*存储空间不足.*避免重复发送/)
      assert.doesNotMatch(error.message, /private/)
      return true
    },
  )
  const timeouts = []
  globalThis.desktop = { requestTimeout: async (...args) => timeouts.push(args) }
  t.after(() => delete globalThis.desktop)
  fetch.mock.mockImplementation(async () => {
    throw new DOMException('private', 'TimeoutError')
  })
  await assert.rejects(api('/session/private/message?before=private'), /读取会话记录.*响应超时/)
  assert.deepEqual(timeouts[0].slice(0, 2), ['route', 'GET /session/:id/message'])
  assert.ok(Number.isInteger(timeouts[0][2]))
  fetch.mock.mockImplementation(async () => {
    throw new DOMException('private', 'AbortError')
  })
  await assert.rejects(api('/path', { signal: AbortSignal.abort() }), /请求已取消/)
  assert.equal(timeouts.length, 1)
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

test('log groups failures by request and diagnosis and keeps only the last elapsed time', (t) => {
  const dir = temporary(t)
  const log = createConnectionLog(dir)
  const failure = {
    ...problem,
    request: 'GET /session/:id/message',
    durationMs: 201,
    detail: '服务已应答',
    hint: '核对会话记录',
  }
  log.record(failure)
  log.record({ ...failure, durationMs: 1250 })
  log.record({ ...failure, request: 'GET /session' })
  log.record({ ...failure, request: 'GET /session', detail: '磁盘已满' })
  log.record({
    ...failure,
    request: 'GET /session/private/message?private',
    detail: 'private\nsecret',
    hint: 'private'.repeat(50),
    durationMs: -1,
    exitCode: 256,
  })
  log.flush()
  const { entries } = createConnectionLog(dir).read()
  assert.equal(entries.length, 4)
  assert.deepEqual(entries[0], { ...failure, at: entries[0].at, count: 2, durationMs: 1250 })
  assert.deepEqual(entries[3], { ...problem, at: entries[3].at })
  assert.doesNotMatch(
    fs.readFileSync(path.join(dir, 'connection-log.json'), 'utf8'),
    /private|secret/,
  )
})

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
    throw new ConnectionError('SSH_TIMEOUT', 'SSH 连接超时', 'tunnel')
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
  assert.match(host.state.error, /4 次.*SSH 连接超时/)
  const entries = log.read().entries
  assert.deepEqual(
    entries.filter((item) => item.reason).map((item) => item.reason),
    ['HEALTH_HTTP', 'SSH_TIMEOUT', 'SSH_TIMEOUT', 'SSH_TIMEOUT', 'SSH_TIMEOUT'],
  )
  assert.doesNotMatch(JSON.stringify(entries), /private|secret|49155/i)
  assert.ok(!JSON.stringify(entries).includes(route))
  ssh.connect = async (connection) => {
    assert.equal(connection.user, profile.user)
    assert.equal(connection.port, target.port)
    assert.equal(connection.resume, 'managed')
    return target
  }
  assert.deepEqual(await pool.connect({ id }), { id })
  assert.equal(host.state.phase, 'online')
  assert.notEqual(host.state.route, route)
  assert.equal(host.state.error, undefined)
})

test('service failures survive a successful automatic reattachment', async (t) => {
  const { log, ssh, pool } = setup(t)
  const { id } = await pool.connect(profile)
  const host = pool.get(id)
  ssh.stopService = async () => {
    throw new ConnectionError('STOP_FAILED', '无法核实进程', 'stop', 11)
  }
  const result = await pool.service({ action: 'restart', id, route: host.state.route })
  assert.equal(result.error, '无法核实进程')
  assert.equal(host.state.phase, 'online')
  assert.ok(
    log
      .read()
      .entries.some(
        (item) => item.reason === 'STOP_FAILED' && item.id === id && item.exitCode === 11,
      ),
  )
})

test('offline retries only resume the original SSH login and service', async (t) => {
  const { pool, ssh, store } = setup(t)
  const { id } = await pool.connect(profile)
  const host = pool.get(id)
  const directory = '/work/original'
  store.workspace(id, { directory, projects: [directory], sessionID: 'ses_original' })
  const [original] = store.read().profiles
  ssh.stopService = async () => {}
  ssh.connect = async () => {
    throw new ConnectionError('SSH_AUTH', 'SSH 认证失败', 'tunnel')
  }
  await pool.service({ action: 'restart', id, route: host.state.route })
  assert.equal(host.state.phase, 'offline')

  let request
  ssh.connect = async (connection) => {
    request = { ...connection }
    return { ...target, port: connection.port ?? target.port }
  }
  for (const edit of [
    { user: 'other' },
    { user: '' },
    { host: 'other.example' },
    { sshPort: 2223 },
    { port: '5100', autoPort: false },
  ]) {
    const form = { ...original, ...edit }
    const result = await pool.connect(form)
    assert.ok(result.id)
    assert.notEqual(result.id, id)
    assert.equal(request.host, form.host)
    assert.equal(request.user, form.user)
    assert.equal(request.sshPort, form.sshPort)
    assert.equal(request.port, form.autoPort ? undefined : 5100)
    assert.ok(!request.resume)
    assert.deepEqual(pool.get(result.id).profile.workspace.projects, [])
    assert.equal(host.state.phase, 'offline')
    await pool.disconnect(result.id)
  }
  assert.deepEqual(await pool.connect(original), { id })
  assert.equal(request.resume, true)
  assert.equal(request.port, target.port)
  assert.equal(host.state.phase, 'online')
  assert.deepEqual(
    store.read().profiles.find((p) => p.id === id),
    original,
  )
})

test('only a current route can report a timeout and diagnostics survive successful recovery', async (t) => {
  const { ssh, log, pool } = setup(t)
  const { id } = await pool.connect(profile)
  const { route } = pool.get(id).state
  const issue = {
    route,
    request: 'GET /session/:id/message',
    durationMs: 30123,
    message: 'private',
    hint: 'private',
  }
  const before = log.read().entries.length
  pool.requestTimeout({ ...issue, request: 'GET /session/private/message' })
  pool.requestTimeout({ ...issue, durationMs: -1 })
  pool.requestTimeout({ ...issue, route: 'private' })
  assert.equal(log.read().entries.length, before)
  pool.requestTimeout(issue)
  const timeout = log.read().entries.at(-1)
  assert.equal(timeout.id, id)
  assert.equal(timeout.durationMs, 30123)
  assert.match(timeout.message, /读取会话记录/)
  assert.equal(timeout.reason, 'ETIMEDOUT')
  assert.doesNotMatch(JSON.stringify(timeout), /private/)
  ssh.emit('diagnostic', {
    stage: 'monitor',
    request: 'GET /global/health',
    durationMs: 734,
    message: '已恢复响应',
  })
  assert.equal(log.read().entries.at(-1).durationMs, 734)
  await pool.disconnect(id)
  pool.requestTimeout(issue)
  assert.equal(log.read().entries.at(-1).message, '已断开连接')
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
