'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ConnectionError } = require('../desktop/ssh.cjs')
const { createConnections } = require('../desktop/connections.cjs')
const { createConnectionTests } = require('../desktop/connection-test.cjs')
const { createStore } = require('../desktop/store.cjs')

const tick = () => new Promise(setImmediate)
const target = (port) => ({
  origin: 'http://127.0.0.1:49155',
  port,
  headers: {},
  version: '1.19.6',
})
const lost = () => new ConnectionError('TUNNEL_CLOSED', 'SSH 隧道已断开', 'tunnel')
const rejected = () =>
  Object.assign(new ConnectionError('STOP_MULTIPLE_LISTENERS', '监听记录有冲突', 'stop', 11), {
    stopUnsent: true,
  })

async function setup(t, form = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'align-lifecycle-'))
  const store = createStore(dir)
  const states = [],
    log = [],
    sessions = [],
    calls = []
  const ops = {
    confirm: async () => ({ response: 1 }),
    connect: async (input) => target(input.port || 4100),
    stop: async () => {},
  }
  function createSSH() {
    const ssh = new EventEmitter()
    sessions.push(ssh)
    ssh.disconnects = 0
    ssh.disconnect = async () => {
      ssh.disconnected = true
      ssh.disconnects++
    }
    ssh.connect = async (input) => {
      ssh.disconnected = false
      calls.push({ ...input })
      return ops.connect(input, ssh)
    }
    ssh.stopService = async (input, restart) => ops.stop(input, restart, ssh)
    return ssh
  }
  const pool = createConnections({
    store,
    createSSH,
    confirm: (options) => ops.confirm(options),
    status: (state) => states.push(state),
    record: (item) => log.push(item),
  })
  t.after(async () => {
    await pool.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const { id } = await pool.connect({ host: 'dev', ...form })
  const host = pool.get(id)
  const { route } = host.state
  const act = (action) => pool.service({ action, id, route: host.state.route })
  return {
    dir,
    store,
    pool,
    id,
    host,
    route,
    sessions,
    live: sessions[0],
    calls,
    ops,
    states,
    log,
    act,
  }
}

for (const action of ['stop', 'restart']) {
  test(
    action + ' preflight keeps the original route, subscriptions and service preferences',
    async (t) => {
      const { store, pool, host, route, sessions, ops, states, live, calls, act } = await setup(t)
      const original = host.gateway
      const gate = Promise.withResolvers()
      ops.stop = () => gate.promise
      const pending = act(action)
      await tick()
      assert.equal(sessions.length, 2)
      assert.equal(store.read().profiles[0].stopped, action === 'stop')
      assert.equal(pool.byRoute(route)?.gateway, original)
      assert.equal(host.state.phase, 'online')
      await assert.rejects(act('restart'), /正在处理/)
      gate.reject(rejected())
      assert.match((await pending).error, /冲突/)
      assert.equal(live.disconnected, false)
      assert.equal(calls.length, 1)
      assert.equal(pool.byRoute(route)?.gateway, original)
      assert.deepEqual(
        states.map((s) => s.phase),
        ['connecting', 'online'],
      )
      assert.equal(store.read().profiles[0].stopped, false)
    },
  )
}

test('monitor failure while stopping cannot start a competing reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { pool, host, route, live, calls, store, ops, act, dir } = await setup(t)
  const gate = Promise.withResolvers()
  ops.stop = () => gate.promise
  const pending = act('stop')
  await tick()
  live.emit('offline', lost())
  assert.equal(host.state.phase, 'stopping')
  assert.equal(pool.byRoute(route), undefined)
  t.mock.timers.tick(60000)
  gate.resolve()
  assert.deepEqual(await pending, { stopped: true })
  assert.equal(host.state.phase, 'stopped')
  assert.equal(calls.length, 1)
  assert.equal(createStore(dir).read().profiles[0].stopped, true)
  ops.connect = async () => {
    throw lost()
  }
  assert.match((await act('start')).error, /断开/)
  assert.equal(host.state.phase, 'stopped')
  assert.equal(store.read().profiles[0].stopped, true)
  ops.connect = async (input) => target(input.port)
  await act('start')
  assert.equal(calls.at(-1).resume, true)
  assert.equal(host.state.phase, 'online')
  assert.equal(store.read().profiles[0].stopped, false)
})

test('successful restart invalidates the old route once and pins the confirmed port', async (t) => {
  const { pool, host, route, ops, states, act, live, store } = await setup(t, {
    startService: false,
  })
  let observed
  ops.connect = async (request) => {
    observed = [
      live.disconnects,
      pool.byRoute(route),
      request.port,
      request.startService,
      request.resume,
    ]
    return target(request.port)
  }
  await act('restart')
  assert.deepEqual(observed, [1, undefined, 4100, true, true])
  assert.notEqual(host.state.route, route)
  assert.deepEqual(
    states.map((s) => s.phase),
    ['connecting', 'online', 'restarting', 'online'],
  )
  assert.equal(store.read().profiles[0].startService, false)
})

test('an uncertain stop never triggers another launch or reports a confirmed stop', async (t) => {
  const { pool, route, host, ops, live, dir, act, calls } = await setup(t)
  ops.stop = async () => {
    throw lost()
  }
  assert.match((await act('stop')).error, /断开/)
  assert.equal(pool.byRoute(route), undefined)
  assert.equal(live.disconnected, true)
  assert.equal(host.state.phase, 'stopped')
  assert.match(host.state.error, /断开/)
  assert.equal(createStore(dir).read().profiles[0].stopped, true)
  assert.equal(calls.length, 1)
})

test('an interrupted restart reattaches only on the original port without launching', async (t) => {
  const { host, route, ops, live, act, calls } = await setup(t)
  ops.stop = async () => {
    live.emit('offline', lost())
    throw lost()
  }
  assert.match((await act('restart')).error, /断开/)
  assert.equal(host.state.phase, 'online')
  assert.notEqual(host.state.route, route)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].startService, false)
  assert.equal(calls[1].resume, true)
  assert.equal(calls[1].port, 4100)
})

test('disconnect cancels both transports and a late stop reply cannot restart anything', async (t) => {
  const { id, pool, calls, sessions, ops, act, states } = await setup(t)
  const gate = Promise.withResolvers()
  ops.stop = () => gate.promise
  const pending = act('restart')
  await tick()
  await pool.disconnect(id)
  assert.equal(sessions.length, 2)
  assert.ok(sessions.every((s) => s.disconnected))
  gate.resolve()
  await pending
  assert.equal(calls.length, 1)
  assert.equal(pool.get(id), undefined)
  assert.equal(states.at(-1).phase, 'idle')
})

test('a changed route invalidates the stop confirmation and disconnect cancels the retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { id, pool, live, ops, calls, act, sessions, store } = await setup(t)
  const gate = Promise.withResolvers()
  ops.confirm = () => gate.promise
  const pending = act('stop')
  live.emit('offline', lost())
  gate.resolve({ response: 1 })
  assert.match((await pending).error, /连接已变化/)
  assert.equal(store.read().profiles[0].stopped, false)
  await pool.disconnect(id)
  t.mock.timers.tick(30000)
  await tick()
  assert.equal(sessions.length, 1)
  assert.equal(calls.length, 1)
})

test('an automatic recovery cycle may issue at most one service launch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { live, host, calls, ops } = await setup(t)
  ops.connect = async (input, ssh) => {
    if (input.startService) ssh.emit('stage', { stage: 'launch', port: input.port })
    if (calls.length < 4) throw lost()
    return target(input.port)
  }
  live.emit('offline', lost())
  for (const delay of [1000, 2000, 4000]) {
    t.mock.timers.tick(delay)
    await tick()
  }
  assert.deepEqual(
    calls.slice(1).map((c) => c.startService),
    [true, false, false],
  )
  assert.equal(host.state.phase, 'online')
})

test('automatic reconnect, read-only diagnostics and manual retry agree on a moved service', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { id, pool, host, live, ops, calls, store } = await setup(t)
  let prompts = 0
  ops.connect = async () => target(30999)
  ops.confirm = async () => ({ response: prompts++ })
  live.emit('offline', lost())
  t.mock.timers.tick(1000)
  await tick()
  assert.equal(host.state.phase, 'offline')
  assert.match(host.state.error, /4100.*30999/)
  assert.equal(prompts, 0)
  assert.equal(calls[1].resume, 'managed')
  assert.equal(live.disconnected, true)
  assert.match((await pool.connect({ host: 'dev' })).error, /离线/)
  const tests = createConnectionTests({
    store,
    diagnosticProfile: pool.diagnosticProfile,
    createSSH: () => ({
      async diagnose(input, trace) {
        await trace('discovery', (s) => Object.assign(s, { source: 'managed', port: 30999 }))
        await trace('health', (s) => Object.assign(s, { port: 30999, status: 200 }))
      },
      async disconnect() {},
    }),
  })
  const report = await tests.run({ id: 1, form: store.read().profiles[0] })
  assert.equal(report.result, 'warning')
  assert.match(report.summary, /4100.*30999/)
  assert.match(report.text, /resume=managed/)
  assert.match((await pool.connect({ id })).error, /取消切换/)
  assert.equal(store.read().profiles[0].port, 4100)
  assert.deepEqual(await pool.connect({ id }), { id })
  assert.equal(host.state.phase, 'online')
  assert.equal(store.read().profiles[0].port, 30999)
})

test('a permanent HTTP authentication failure stops background retries immediately', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { host, live, calls } = await setup(t)
  live.emit('offline', new ConnectionError('HEALTH_AUTH', 'HTTP 401', 'monitor'))
  t.mock.timers.tick(90000)
  assert.equal(host.state.phase, 'offline')
  assert.match(host.state.error, /401/)
  assert.equal(calls.length, 1)
})

test('restoring a saved workspace never silently accepts a different service', async (t) => {
  const { pool, id, store, ops, calls } = await setup(t)
  await pool.disconnect(id)
  store.workspace(id, { projects: ['/project'], directory: '/project', sessionID: 'prior' })
  const saved = store.read().profiles[0]
  let prompts = 0
  ops.confirm = async () => {
    prompts++
    return { response: 1 }
  }
  ops.connect = async () => target(49122)
  assert.match((await pool.connect({ ...saved, restore: true })).error, /4100.*49122/)
  assert.equal(prompts, 0)
  assert.equal(calls.at(-1).resume, 'managed')
  assert.deepEqual(store.read().profiles[0], saved)
  assert.deepEqual(await pool.connect(saved), { id })
  assert.equal(prompts, 1)
  assert.equal(store.read().profiles[0].port, 49122)
  assert.deepEqual(store.read().profiles[0].workspace, saved.workspace)
})

test('a new automatic connection cannot launch on a stopped default port', async (t) => {
  const { pool, id, ops, act, calls } = await setup(t, { port: 4096 })
  await act('stop')
  await pool.disconnect(id)
  ops.connect = async () => {
    throw new ConnectionError('DISCOVERY_EMPTY', '没有服务')
  }
  await pool.connect({ host: 'dev' })
  assert.equal(calls.at(-1).startService, false)
})

test('an unconfirmed stop survives restart and only an explicit start may launch', async (t) => {
  const { pool, id, dir, ops, act, calls, store } = await setup(t)
  ops.stop = async () => {
    throw lost()
  }
  assert.match((await act('stop')).error, /未确认/)
  const saved = createStore(dir).read().profiles[0]
  assert.equal(saved.stopPending, true)
  await pool.disconnect(id)
  ops.connect = async (input) => {
    if (!input.startService) throw new ConnectionError('DISCOVERY_EMPTY', '没有服务')
    return target(input.port)
  }
  assert.match((await pool.connect(saved)).error, /没有服务/)
  assert.equal(calls.at(-1).startService, false)
  assert.deepEqual(await pool.service({ profile: saved, action: 'start' }), { id })
  assert.equal(calls.at(-1).startService, true)
  assert.equal(calls.at(-1).resume, true)
  assert.equal(store.read().profiles[0].stopPending, undefined)
})

test('a failed stop intent write leaves the tunnel running and never sends a command', async (t) => {
  const { dir, store, act, sessions, pool, host, route } = await setup(t)
  fs.mkdirSync(path.join(dir, 'profiles.json.tmp'))
  assert.ok((await act('stop')).error)
  assert.equal(sessions.length, 1)
  assert.equal(pool.byRoute(route), host)
  assert.equal(store.read().profiles[0].stopped, false)
  await assert.rejects(pool.disconnect(host.id))
  assert.equal(pool.byRoute(route), undefined)
  assert.equal(sessions[0].disconnected, true)
})

test('a cancelled in-flight retry cannot focus or restore the workspace after disconnect', async (t) => {
  const { pool, id, store, live, ops } = await setup(t)
  live.emit('offline', new ConnectionError('SSH_AUTH', 'SSH 认证失败', 'tunnel'))
  const gate = Promise.withResolvers()
  ops.connect = () => gate.promise
  const pending = pool.connect({ id })
  await pool.disconnect(id)
  gate.resolve(target(4100))
  assert.deepEqual(await pending, { cancelled: true })
  assert.equal(pool.get(id), undefined)
  assert.deepEqual(store.read().resumeHosts, [])
})
