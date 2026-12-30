'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const { setImmediate } = require('node:timers/promises')
const { validateManifest, validateHostRequest } = require('../desktop/plugin-manifest.cjs')
const { verifyPackage } = require('../desktop/plugins.cjs')
const workerSource = require('../desktop/plugin-worker.cjs')

const url = 'https://metrics.example/usage?scope=project'
const file = 'status/data.json'
const manifest = {
  api: 2,
  id: 'host-tools',
  name: '主机工具',
  version: '1.0.0',
  permissions: ['host.read', 'host.exec', 'host.network'],
  commands: [{ id: 'allow', title: '授权' }],
  host: {
    files: [file, '/proc/meminfo', '~/notes.txt'],
    commands: [{ program: 'uptime' }, { program: './stats', args: ['a b', ''] }],
    requests: [{ url }, { url, method: 'POST' }],
  },
}
const plugin = validateManifest(manifest)
const call = (name, ...args) => validateHostRequest(plugin, 'host.' + name, args)

test('host declarations survive package verification with explicit defaults for the prompt', () => {
  const payload = JSON.stringify({ ...manifest, script: 'function activate() {}' })
  const { info } = verifyPackage(Buffer.from(JSON.stringify({ payload })))
  assert.deepEqual(info.host, {
    files: [file, '/proc/meminfo', '~/notes.txt'],
    commands: [
      { program: 'uptime', args: [] },
      { program: './stats', args: ['a b', ''] },
    ],
    requests: [
      { url, method: 'GET' },
      { url, method: 'POST' },
    ],
  })
  const metadata = validateManifest({ ...manifest, permissions: ['host.read'], host: undefined })
  assert.deepEqual(validateHostRequest(metadata, 'host.current', []), { op: 'current' })
  assert.throws(() => validateHostRequest(metadata, 'host.authorize', []), /未声明/)
  assert.throws(() => validateHostRequest(metadata, 'host.stat', [file]))
  assert.throws(() => validateHostRequest(metadata, 'host.exec', ['uptime']))
  assert.throws(() => validateHostRequest(metadata, 'host.fetch', [url]))
})

test('the manifest rejects grant mismatches, misleading labels and oversized host resources', () => {
  for (const permission of manifest.permissions) {
    const permissions = manifest.permissions.filter((p) => p !== permission)
    assert.throws(() => validateManifest({ ...manifest, permissions }))
  }
  for (const invalid of [
    { runtime: 'native', id: 'permission-review' },
    { permissions: [] },
    { permissions: ['host.exec'], host: {} },
    { permissions: ['host.network'], host: {} },
  ])
    assert.throws(() => validateManifest({ ...manifest, ...invalid }))
  for (const invalid of [
    { files: ['a/../b'] },
    { files: ['~user/file'] },
    { files: ['file\nother'] },
    { files: ['a\u202efake'] },
    { files: [file, file] },
    { files: Array.from({ length: 17 }, (_, i) => 'f' + i) },
    { files: Array.from({ length: 4 }, (_, i) => i + '长'.repeat(420)) },
    { commands: [{ program: 'echo warning' }] },
    { commands: [{ program: '../tool' }] },
    { commands: [{ program: 'echo', args: ['a\0b'] }] },
    { commands: [{ program: 'echo', args: Array(33).fill('x') }] },
    { commands: [{ program: 'echo', shell: true }] },
    { requests: [{ url, method: 'PUT' }] },
    { requests: [{ url }, { url, method: 'GET' }] },
    ...[
      'file:///tmp/data',
      'http://a@b',
      'https://u:p@example.org/',
      'http://@b',
      'http:///name',
      'http://a\\b',
      'http://a:65536',
      url + '#hidden',
      url + '\n',
    ].map((url) => ({ requests: [{ url }] })),
  ])
    assert.throws(() => validateManifest({ ...manifest, host: { ...manifest.host, ...invalid } }))
})

test('host operations match exact file, argv, URL and method and constrain request options', () => {
  assert.deepEqual(call('stat', file), { op: 'stat', path: file })
  assert.deepEqual(call('readText', '~/notes.txt'), { op: 'readText', path: '~/notes.txt' })
  assert.deepEqual(call('exec', 'uptime'), { op: 'exec', program: 'uptime', args: [] })
  assert.deepEqual(call('exec', './stats', ['a b', '']), {
    op: 'exec',
    program: './stats',
    args: ['a b', ''],
  })
  assert.deepEqual(call('fetch', url), { op: 'fetch', url, headers: {}, method: 'GET' })
  const options = {
    method: 'POST',
    headers: { Authorization: 'Bearer test' },
    body: '中'.repeat(21845) + 'x',
  }
  assert.deepEqual(call('fetch', url, options), { op: 'fetch', url, ...options })
  for (const [method, ...args] of [
    ['current', { route: 'other' }],
    ['authorize', true],
    ['open', file],
    ['readText', './' + file],
    ['stat', file, 'extra'],
    ['exec', './stats', ['a b']],
    ['exec', './stats', ['', 'a b']],
    ['exec', 'uptime', ['extra']],
    ['fetch', url + '/'],
    ['fetch', url.toUpperCase()],
    ['fetch', url, { body: '' }],
    ['fetch', url, { redirect: 'follow' }],
    ['fetch', url, { ...options, body: options.body + 'x' }],
  ])
    assert.throws(() => call(method, ...args))
  for (const headers of [
    { A: '1', a: '2' },
    { A: 'value\r\nnext' },
    { Test: 'x'.repeat(16384) },
    Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['test' + i, 'value'])),
    ...[
      'hOsT',
      'cookie',
      'content-Length',
      'Connection',
      'transfer-encoding',
      'Proxy-Authorization',
      'Sec-Fetch-Dest',
      'X-Forwarded-Host',
      'X-HTTP-Method-Override',
      'Bad Name',
    ].map((name) => ({ [name]: 'value' })),
  ])
    assert.throws(() => call('fetch', url, { headers }))
})

test('renderer validates hand-written host RPCs before consuming user gestures or starting IPC', async (t) => {
  const { request, allowedEvent } = await import('../renderer/plugin-api.mjs')
  const queryHost = t.mock.fn()
  const consume = t.mock.fn(() => {
    throw Error('no command')
  })
  const invoke = (p, name, args) => request(p, { queryHost }, 'host.' + name, args, consume)
  const ordinary = validateManifest({ ...manifest, permissions: ['events'], host: undefined })
  assert.equal(allowedEvent(ordinary, 'host.changed'), false)
  assert.equal(allowedEvent(plugin, 'host.changed'), true)
  assert.throws(() => invoke(ordinary, 'current', []), /权限/)
  assert.throws(() => invoke(ordinary, 'authorize', []), /权限/)
  assert.throws(() => invoke(plugin, 'authorize', ['other']))
  assert.throws(() => invoke(plugin, 'exec', ['other']))
  assert.equal(consume.mock.callCount(), 0)
  assert.throws(() => invoke(plugin, 'authorize', []), /no command/)
  assert.equal(queryHost.mock.callCount(), 0)
  invoke(plugin, 'readText', [file])
  assert.equal(consume.mock.callCount(), 1)
  assert.deepEqual(queryHost.mock.calls[0].arguments, ['host.readText', [file]])
})

test('worker host snapshots, command consent, per-instance routing, cleanup and unsubscribe', async (t) => {
  const { startWorker, statusSource } = await import('../renderer/plugin-runtime.mjs')
  const oldWorker = globalThis.Worker
  const oldWindow = globalThis.window
  t.after(() => {
    if (oldWorker === undefined) delete globalThis.Worker
    else globalThis.Worker = oldWorker
    if (oldWindow === undefined) delete globalThis.window
    else globalThis.window = oldWindow
  })
  const self = { navigator: {}, changes: [] }
  const channel = {
    postMessage(data) {
      queueMicrotask(() => self.onmessage({ data: structuredClone(data) }))
    },
    terminate: t.mock.fn(),
  }
  globalThis.Worker = class {
    constructor() {
      return channel
    }
  }
  const calls = []
  const current = {
    id: 'host-a',
    name: '开发机',
    user: 'test',
    host: 'dev',
    sshPort: null,
    authorized: false,
    authorization: 'none',
  }
  const delayed = Promise.withResolvers()
  globalThis.window = {
    desktop: {
      async plugin(data) {
        calls.push(data)
        if (data.method === 'host.current') return { value: { ...current } }
        if (data.method === 'host.authorize') {
          current.authorization = 'host'
          return { value: (current.authorized = true) }
        }
        if (data.method === 'host.readText') return delayed.promise
        return { value: data.args }
      },
    },
  }
  const host = {
    current: {
      api: { route: 'live' },
      profileID: current.id,
      directory: '/project',
      report: assert.fail,
    },
  }
  const digest = 'a'.repeat(64)
  const worker = startWorker({ ...plugin, digest }, host, statusSource())
  const script =
    'function activate(api) { self.host = api.host;' +
    ' self.off = api.host.onChange(info => self.changes.push(info));' +
    ' api.commands.register("allow", async () => { self.ok = await api.host.authorize() }) }'
  vm.runInNewContext(workerSource(script), {
    self,
    postMessage(message) {
      const data = structuredClone(message)
      queueMicrotask(() => channel.onmessage({ data }))
    },
  })
  await setImmediate()
  assert.deepEqual(self.changes, [current])
  const { instanceID } = calls[0]
  assert.match(instanceID, /^[0-9a-f-]{36}$/)
  assert.deepEqual(calls[0], {
    action: 'host',
    instanceID,
    route: 'live',
    id: current.id,
    directory: '/project',
    digest,
    method: 'host.current',
    args: [],
  })
  await assert.rejects(self.host.authorize(), /主动执行/)
  assert.equal(calls.length, 1)
  worker.run(plugin.commands[0], {})
  await setImmediate()
  assert.equal(self.ok, true)
  assert.deepEqual(self.changes, [
    { ...current, authorized: false, authorization: 'none' },
    current,
  ])
  worker.refreshHost()
  await setImmediate()
  assert.equal(self.changes.length, 2)
  assert.deepEqual(self.changes.at(-1), current)
  current.authorization = 'none'
  current.authorized = false
  worker.refreshHost()
  await setImmediate()
  assert.equal(self.changes.length, 3)
  assert.deepEqual(self.changes.at(-1), current)
  self.off()
  worker.event('host.changed', current)
  await setImmediate()
  assert.equal(self.changes.length, 3)
  assert.deepEqual(await self.host.current(), current)
  assert.deepEqual(await self.host.exec('uptime'), ['uptime', []])
  assert.deepEqual(await self.host.stat(file), [file])
  assert.deepEqual(await self.host.fetch(url), [url, {}])
  const pending = self.host.readText(file)
  await setImmediate()
  host.current.api.route = 'new'
  delayed.resolve({ value: 'old data' })
  await assert.rejects(pending, /变化/)
  await assert.rejects(self.host.current(), /变化/)
  assert.ok(calls.every((data) => data.instanceID === instanceID && data.route === 'live'))
  worker.stop()
  worker.stop()
  assert.equal(channel.terminate.mock.callCount(), 1)
  assert.deepEqual(calls.at(-1), { action: 'host-stop', instanceID })
})
