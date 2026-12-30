'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPluginHost } = require('../desktop/plugin-host.cjs')
const { createPlugins } = require('../desktop/plugins.cjs')
const { archive } = require('../plugin-sdk/pack.cjs')

const url = 'https://service.example/metrics'
const file = '/proc/meminfo'
const manifest = {
  api: 2,
  id: 'example',
  name: '测试插件',
  version: '1.0.0',
  script: 'function activate() {}',
  permissions: ['host.read', 'host.exec', 'host.network'],
  host: {
    files: [file],
    commands: [{ program: 'uptime', args: ['-p'] }],
    requests: [{ url, method: 'POST' }],
  },
}
const accept = { showMessageBox: async () => ({ response: 1 }) }

async function fixture(t, { bundled = false, spec = manifest } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'align-grants-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const bytes = archive(spec)
  const ctx = {
    bytes,
    data: {
      instanceID: randomUUID(),
      directory: '/work/demo',
      id: 'profile',
      route: randomUUID(),
    },
    host: {
      profile: {
        id: 'profile',
        alias: '开发',
        user: 'dev',
        host: 'test.example',
        sshPort: 2222,
        prefix: 'SECRET',
      },
      hostRequest(request, signal) {
        ctx.calls.push({ request, signal })
        return ctx.result
      },
    },
    active: true,
    events: [],
    calls: [],
    result: 'file content',
    get plugin() {
      return ctx.plugins.status()[0]
    },
    get prompts() {
      return ctx.events.filter((event) => event.type === 'prompt').map((event) => event.prompt)
    },
    restart() {
      ctx.service?.cancelAll()
      ctx.plugins = createPlugins(folder, bundled ? [bytes.toString()] : [])
      ctx.service = createPluginHost(ctx.plugins, (event) => ctx.events.push(event))
      ctx.data.instanceID = randomUUID()
      ctx.data.route = randomUUID()
    },
    async run(method, args = [], patch = {}) {
      const data = {
        ...ctx.data,
        digest: ctx.plugin.digest,
        method: 'host.' + method,
        args,
        ...patch,
      }
      return (
        await ctx.service.handle(ctx.plugin, data, ctx.host, () => ctx.active && ctx.host.profile)
      ).value
    },
    async approve(approved = true) {
      const pending = ctx.run('authorize')
      ctx.service.answer(ctx.prompts.at(-1).token, approved)
      return pending
    },
  }
  ctx.restart()
  if (bundled) await ctx.plugins.manage({ action: 'enable', id: spec.id, enabled: true }, accept)
  else await ctx.plugins.manage({ action: 'install', bytes }, accept)
  return ctx
}

test('metadata and unauthorized polling never start SSH or open prompts; cancellation persists nothing', async (t) => {
  const ctx = await fixture(t)
  assert.deepEqual(await ctx.run('current'), {
    id: 'profile',
    name: '开发',
    host: 'test.example',
    user: 'dev',
    sshPort: 2222,
    authorized: false,
    authorization: 'none',
  })
  await assert.rejects(ctx.run('readText', [file]), /授权/)
  assert.equal(ctx.prompts.length, 0)
  assert.equal(await ctx.approve(false), false)
  await assert.rejects(ctx.run('stat', [file]), /授权/)
  assert.equal(ctx.prompts.length, 1)
  assert.equal(ctx.calls.length, 0)
  assert.deepEqual(ctx.plugin.hostGrants, [])
})

test('only the main-process scope is displayed and every request is revalidated after consent', async (t) => {
  const ctx = await fixture(t)
  assert.equal(await ctx.approve(), true)
  assert.equal(await ctx.run('authorize'), true)
  assert.equal(ctx.prompts.length, 1)
  const [prompt] = ctx.prompts
  assert.ok(!Object.hasOwn(prompt, 'projectBound'))
  assert.equal(prompt.host, 'test.example')
  assert.equal(prompt.user, 'dev')
  assert.equal(prompt.sshPort, 2222)
  assert.ok(!Object.hasOwn(prompt, 'directory'))
  assert.deepEqual(prompt.plugin.host, manifest.host)
  assert.doesNotMatch(JSON.stringify(prompt), /SECRET/)
  assert.equal((await ctx.run('current')).authorization, 'host')
  assert.equal(await ctx.run('readText', [file]), 'file content')
  await ctx.run('stat', [file])
  await ctx.run('exec', ['uptime', ['-p']])
  await ctx.run('fetch', [url, { method: 'POST', body: 'demo' }])
  const { directory } = ctx.data
  assert.deepEqual(
    ctx.calls.map(({ request }) => request),
    [
      { op: 'readText', path: file, directory },
      { op: 'stat', path: file, directory },
      { op: 'exec', program: 'uptime', args: ['-p'], directory },
      { op: 'fetch', url, method: 'POST', headers: {}, body: 'demo', directory },
    ],
  )
  await assert.rejects(ctx.run('readText', ['/etc/hosts']), /未声明/)
  await assert.rejects(ctx.run('exec', ['uptime', ['-s']]), /未声明/)
  await assert.rejects(ctx.run('fetch', [url]), /未声明/)
  for (const patch of [
    { id: 'other' },
    { directory: '/other' },
    { route: randomUUID() },
    { digest: 'b'.repeat(64) },
  ])
    await assert.rejects(ctx.run('stat', [file], patch), /授权|变化/)
  assert.equal(ctx.calls.length, 4)
})

test('commands and relative files use the new project directory without asking again', async (t) => {
  const ctx = await fixture(t, {
    spec: { ...manifest, host: { ...manifest.host, files: ['status.json'] } },
  })
  await ctx.approve()
  for (const directory of ['/work/other', '/work/demo']) {
    ctx.service.stop(ctx.data.instanceID)
    ctx.data.instanceID = randomUUID()
    ctx.data.directory = directory
    assert.equal((await ctx.run('current')).authorization, 'host')
    assert.equal(await ctx.run('authorize'), true)
    await ctx.run('exec', ['uptime', ['-p']])
    await ctx.run('readText', ['status.json'])
    assert.equal(ctx.calls.at(-2).request.directory, directory)
    assert.equal(ctx.calls.at(-1).request.directory, directory)
    ctx.restart()
  }
  assert.equal(ctx.prompts.length, 1)
  assert.equal(ctx.plugin.hostGrants.length, 1)
  assert.ok(!Object.hasOwn(ctx.plugin.hostGrants[0], 'directory'))
})

test('fixed paths and HTTP access follow the configured SSH identity, not the project or route', async (t) => {
  const ctx = await fixture(t, {
    spec: {
      ...manifest,
      permissions: ['host.read', 'host.network'],
      host: { files: [file, '~/info'], requests: [{ url }] },
    },
  })
  await ctx.approve()
  const initial = ctx.host.profile
  ctx.restart()
  ctx.data.directory = '/work/other'
  for (const difference of [{ host: 'other.example' }, { user: 'other' }, { sshPort: 2223 }]) {
    ctx.host.profile = { ...initial, ...difference }
    assert.equal((await ctx.run('current')).authorized, false)
    await assert.rejects(ctx.run('readText', [file]), /授权/)
    ctx.service.stop(ctx.data.instanceID)
  }
  ctx.host.profile = { ...initial, alias: '新名称', port: 8000 }
  assert.equal((await ctx.run('current')).authorization, 'host')
  assert.equal(await ctx.run('readText', [file]), 'file content')
  assert.equal(ctx.prompts.length, 1)
})

test('only packages from the current build bypass consent; replacing with identical manual bytes cancels work', async (t) => {
  const ctx = await fixture(t, { bundled: true })
  assert.equal((await ctx.run('current')).authorization, 'bundled')
  assert.equal(await ctx.run('authorize'), true)
  assert.equal(ctx.prompts.length, 0)
  await assert.rejects(ctx.run('exec', ['uptime', ['-s']]), /未声明/)
  const late = Promise.withResolvers()
  ctx.result = late.promise
  const reading = ctx.run('readText', [file])
  await ctx.plugins.manage({ action: 'install', bytes: ctx.bytes }, accept)
  ctx.service.invalidate()
  assert.ok(ctx.calls[0].signal.aborted)
  late.resolve('stale')
  await assert.rejects(reading, /失效/)
  assert.equal((await ctx.run('current')).authorized, false)
  await assert.rejects(ctx.run('readText', [file]), /授权/)
})

test('a stale dialog cannot grant access to its stopped Worker or a newer request', async (t) => {
  const ctx = await fixture(t)
  const previous = ctx.run('authorize')
  const [old] = ctx.prompts
  await assert.rejects(ctx.run('authorize'), /等待/)
  await assert.rejects(ctx.run('stat', [file]), /授权/)
  ctx.service.stop(ctx.data.instanceID)
  await assert.rejects(previous, /失效/)
  assert.deepEqual(ctx.events.at(-1), { type: 'close', token: old.token })
  const next = ctx.run('authorize')
  ctx.service.answer(old.token, true)
  ctx.service.answer(ctx.prompts.at(-1).token, false)
  assert.equal(await next, false)
  assert.equal((await ctx.run('current')).authorized, false)
  const final = ctx.run('authorize')
  ctx.service.answer(ctx.prompts.at(-1).token, true)
  ctx.active = false
  await assert.rejects(final, /失效/)
  assert.equal(ctx.plugin.hostGrants.length, 0)
})

test('shutdown and revocation both cancel in-flight work; only revocation clears saved access', async (t) => {
  for (const mode of ['invalidate', 'cancelAll', 'stop', 'revoke']) {
    const ctx = await fixture(t)
    await ctx.approve()
    const late = Promise.withResolvers()
    ctx.result = late.promise
    const result = ctx.run('readText', [file])
    const [{ signal }] = ctx.calls
    ctx.service.invalidate()
    assert.equal(signal.aborted, false)
    if (mode === 'invalidate') ctx.active = false
    if (mode === 'revoke') {
      const { id, digest, hostGrants } = ctx.plugin
      await ctx.plugins.manage({ action: 'revoke-host', id, digest, key: hostGrants[0].key })
      ctx.service.invalidate()
    } else ctx.service[mode](ctx.data.instanceID)
    assert.equal(signal.aborted, true)
    ctx.active = true
    late.resolve('stale content')
    await assert.rejects(result, /失效/)
    ctx.restart()
    assert.equal((await ctx.run('current')).authorized, mode !== 'revoke')
  }
})
