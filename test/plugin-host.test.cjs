'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { createPluginHost } = require('../desktop/plugin-host.cjs')
const { validateManifest } = require('../desktop/plugin-manifest.cjs')

const url = 'https://service.example/metrics'
const file = '/proc/meminfo'
const plugin = validateManifest({
  api: 2,
  id: 'example',
  name: '测试插件',
  version: '1.0.0',
  permissions: ['host.read', 'host.exec', 'host.network'],
  host: {
    files: [file],
    commands: [{ program: 'uptime', args: ['-p'] }],
    requests: [{ url, method: 'POST' }],
  },
})

function fixture() {
  const ctx = {
    data: {
      instanceID: randomUUID(),
      directory: '/work/demo',
      id: 'profile',
      digest: 'a'.repeat(64),
      route: randomUUID(),
    },
    host: {
      profile: {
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
    response: 1,
    prompts: [],
    calls: [],
    result: 'file content',
  }
  ctx.service = createPluginHost((options) => {
    ctx.prompts.push(options)
    return ctx.prompt || { response: ctx.response }
  })
  ctx.run = async (method, args = [], patch = {}) => {
    const data = { ...ctx.data, method: 'host.' + method, args, ...patch }
    return (await ctx.service.handle(plugin, data, ctx.host, () => ctx.active && ctx.host.profile))
      .value
  }
  return ctx
}

test('reading metadata and unauthorized polling never start SSH or open prompts', async () => {
  const ctx = fixture()
  assert.deepEqual(await ctx.run('current'), {
    id: 'profile',
    name: '开发',
    host: 'test.example',
    user: 'dev',
    sshPort: 2222,
    authorized: false,
  })
  await assert.rejects(ctx.run('readText', [file]), /授权/)
  assert.equal(ctx.prompts.length, 0)
  ctx.response = 0
  assert.equal(await ctx.run('authorize'), false)
  await assert.rejects(ctx.run('stat', [file]), /授权/)
  assert.equal(ctx.prompts.length, 1)
  assert.equal(ctx.calls.length, 0)
})

test('a grant shows the precise scope and dispatches only matching requests for this Worker', async () => {
  const ctx = fixture()
  assert.equal(await ctx.run('authorize'), true)
  assert.equal(await ctx.run('authorize'), true)
  assert.equal(ctx.prompts.length, 1)
  const [{ detail, message, defaultId, cancelId }] = ctx.prompts
  assert.match(message, /测试插件.*dev@test.example/)
  for (const text of ['2222', ctx.data.directory, file, '["uptime","-p"]', 'POST ' + url])
    assert.ok(detail.includes(text))
  assert.doesNotMatch(detail, /SECRET/)
  assert.equal(defaultId, 0)
  assert.equal(cancelId, 0)
  assert.equal((await ctx.run('current')).authorized, true)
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
    { instanceID: randomUUID() },
  ])
    await assert.rejects(ctx.run('stat', [file], patch), /授权/)
  assert.equal(ctx.calls.length, 4)
})

test('a stopped Worker cannot revive a pending authorization or overwrite a new one', async () => {
  const ctx = fixture()
  let allow
  ctx.prompt = new Promise((resolve) => (allow = resolve))
  const result = ctx.run('authorize')
  await assert.rejects(ctx.run('authorize'), /等待/)
  await assert.rejects(ctx.run('stat', [file]), /授权/)
  ctx.service.stop(ctx.data.instanceID)
  ctx.prompt = null
  assert.equal(await ctx.run('authorize'), true)
  allow({ response: 1 })
  await assert.rejects(result, /失效/)
  assert.equal((await ctx.run('current')).authorized, true)
})

test('invalidation, renderer exit and Worker shutdown abort work and discard late replies', async () => {
  for (const mode of ['invalidate', 'cancelAll', 'stop']) {
    const ctx = fixture()
    await ctx.run('authorize')
    let finish
    ctx.result = new Promise((resolve) => (finish = resolve))
    const result = ctx.run('readText', [file])
    const [{ signal }] = ctx.calls
    ctx.service.invalidate()
    assert.equal(signal.aborted, false)
    if (mode === 'invalidate') ctx.active = false
    ctx.service[mode](ctx.data.instanceID)
    assert.equal(signal.aborted, true)
    ctx.active = true
    finish('stale content')
    await assert.rejects(result, /失效/)
    assert.equal((await ctx.run('current')).authorized, false)
  }
})
