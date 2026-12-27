'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { keyOf, claimManual } = require('../renderer/permission-lock.cjs')
const api = import('../renderer/plugin-api.mjs')

const plugin = (...permissions) => ({
  name: '示例插件',
  digest: 'a'.repeat(64),
  permissions,
  settings: [{ key: 'label' }],
})

function mockWindow(t, value) {
  const previous = globalThis.window
  globalThis.window = value
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
}

test('event subscriptions require the events grant and the relevant read grant', async () => {
  const { allowedEvent } = await api
  const grants = {
    'session.changed': 'session.read',
    'session.created': 'session.read',
    'session.idle': 'session.read',
    'project.changed': 'project.read',
    'permission.requested': 'permission.read',
    'message.received': 'message.read',
  }
  for (const [event, grant] of Object.entries(grants)) {
    assert.equal(allowedEvent(plugin('events'), event), false)
    assert.equal(allowedEvent(plugin(grant), event), false)
    assert.equal(allowedEvent(plugin('events', grant), event), true)
  }
  assert.equal(allowedEvent(plugin(), 'settings.changed'), false)
  assert.equal(allowedEvent(plugin('events'), 'settings.changed'), true)
  assert.equal(allowedEvent(plugin('events', ...Object.values(grants)), 'unknown'), false)
})

test('command visibility follows the selected session, message role and selection', async () => {
  const { matches } = await api
  const context = { session: { id: 's' }, message: { role: 'assistant' }, selection: 'text' }
  for (const condition of ['session.exists', 'selection.exists', 'message.assistant']) {
    assert.equal(matches(condition, {}), false)
    assert.equal(matches(condition, context), true)
  }
  assert.equal(matches('message.user', context), false)
  assert.equal(matches('message.user', { message: { role: 'user' } }), true)
  assert.equal(matches('selection.exists', { selection: '' }), false)
  assert.equal(matches('project.exists', {}), true)
  assert.equal(matches(undefined, {}), true)
  assert.equal(matches('unknown.condition', context), false)
})

test('command context exposes only authorized fields and visible message text', async () => {
  const { commandContext } = await api
  const session = { id: 's', title: 'Target', parentID: 'parent' }
  const message = { id: 'm', role: 'assistant', sessionID: 's' }
  const permission = { id: 'p', sessionID: 's', permission: 'bash' }
  const target = {
    session: { ...session, directory: '/private' },
    message: { ...message, providerID: 'private' },
    selection: 'two',
    permission: {
      ...permission,
      patterns: ['npm *', 42],
      metadata: { command: 'npm test', internal: 'private' },
    },
  }
  const parts = [
    { type: 'text', text: 'one' },
    { type: 'tool', text: 'tool results' },
    { type: 'text', text: 'hidden', synthetic: true },
    { type: 'text', text: 'hidden', ignored: true },
    { type: 'text', text: 'two' },
  ]
  const host = { d: { part: { m: parts } }, current: { id: 'active', title: 'Active' } }
  const context = (...permissions) => commandContext(plugin(...permissions), host, target)
  assert.deepEqual(context(), {})
  assert.deepEqual(context('session.read'), { session })
  assert.deepEqual(commandContext(plugin('session.read'), host, {}), { session: host.current })
  assert.deepEqual(context('message.read'), {
    message: { ...message, text: 'one\ntwo' },
    selection: 'two',
  })
  assert.deepEqual(context('permission.read'), {
    permission: { ...permission, patterns: ['npm *'], command: 'npm test' },
  })
})

test('file reads require the exact previewed project-relative path, even for sibling files', async () => {
  const { request } = await api
  const preview = { current: null }
  const read = (path, p = plugin('file.read')) => request(p, { preview }, 'files.read', [path])
  const path = 'docs/笔记.md'
  assert.throws(() => read(path), /预览/)
  preview.current = { path, content: 'visible' }
  assert.throws(() => read(path, plugin()), /file.read/)
  assert.equal(read(path), 'visible')
  for (const other of ['docs/other.md', 'other/笔记.md', '笔记.md'])
    assert.throws(() => read(other), /预览/)
  for (const unsafe of ['', '/other/笔记.md', '../笔记.md', 'docs/../笔记.md']) {
    preview.current.path = unsafe
    assert.throws(() => read(unsafe), /预览/)
  }
})

test('workers may read a declared setting but cannot list or write settings through IPC', async (t) => {
  const { request } = await api
  const ipc = t.mock.fn(() => ({ value: '草稿' }))
  mockWindow(t, { desktop: { plugin: ipc } })
  const host = { directory: '/work', profileID: 'profile', api: { route: 'gateway-a' } }
  const call = (method, args) => request(plugin('storage'), host, method, args)
  assert.throws(() => call('settings.get', ['other']), /未声明/)
  assert.throws(() => call('settings.list', []), /未知/)
  assert.throws(() => call('settings.save', [{ label: 'other' }]), /未知/)
  assert.throws(() => call('settings.get', 'label'), /参数/)
  assert.equal(ipc.mock.callCount(), 0)
  assert.equal(await call('settings.get', ['label']), '草稿')
  assert.deepEqual(ipc.mock.calls[0].arguments, [
    {
      action: 'data',
      route: 'gateway-a',
      id: 'profile',
      directory: '/work',
      digest: plugin().digest,
      method: 'settings.get',
      args: ['label'],
    },
  ])
})

test('a background OpenCode worker cannot access a CLI composer even with both grants', async () => {
  const { request } = await api
  const worker = plugin('composer.read', 'composer.write')
  assert.throws(() => request(worker, {}, 'composer.get', []), /没有可用的 OpenCode 草稿/)
  assert.throws(
    () => request(worker, {}, 'composer.insert', ['note'], () => {}),
    /没有可用的 OpenCode 草稿/,
  )
})

test('sensitive operations require their grants before consuming a user gesture', async (t) => {
  const { request } = await api
  const deny = t.mock.fn(() => {
    throw Error('no gesture')
  })
  for (const [method, args, grants] of [
    ['composer.insert', ['draft'], ['composer.write']],
    ['files.save', ['notes.txt', 'text'], ['file.save']],
    ['permissions.reply', ['p', 'once'], ['permission.read', 'permission.reply']],
  ]) {
    for (const grant of grants) {
      const missing = plugin(...grants.filter((g) => g !== grant))
      assert.throws(() => request(missing, {}, method, args, deny), /未获得权限/)
    }
    assert.throws(() => request(plugin(...grants), {}, method, args, deny), /no gesture/)
  }
  assert.equal(deny.mock.callCount(), 3)
})

async function approval(t) {
  const { request } = await api
  const session = { id: 's', title: '修复构建' }
  const item = {
    id: 'p/1',
    sessionID: session.id,
    permission: 'bash',
    metadata: { command: 'npm test' },
    patterns: ['npm *'],
  }
  const host = {
    d: {
      live: true,
      session: [session],
      permission: { s: [item, { ...item, id: 'q', questions: [] }] },
    },
    directory: '/work',
    api: t.mock.fn(async () => true),
    attempts: new Map(),
    update: t.mock.fn(),
    reconcile: t.mock.fn(),
  }
  const confirm = t.mock.fn(() => true)
  mockWindow(t, { confirm })
  const p = plugin('permission.read', 'permission.reply')
  const call = (method, args) => request(p, host, method, args, () => {})
  const reply = (mode, id = item.id) => call('permissions.reply', [id, mode])
  return {
    host,
    confirm,
    key: keyOf(host.directory, item),
    reply,
    list: () => call('permissions.list', []),
  }
}

test('approval requires a live pending permission and confirmation of the specific command', async (t) => {
  const { reply, list, host, confirm } = await approval(t)
  assert.deepEqual(
    list().map((p) => p.id),
    ['p/1'],
  )
  await assert.rejects(reply('always'), /无效/)
  await assert.rejects(reply('once', 'q'), /无效/)
  host.d.live = false
  await assert.rejects(reply('once'), /无效/)
  assert.equal(confirm.mock.callCount(), 0)
  host.d.live = true
  confirm.mock.mockImplementationOnce(() => false)
  assert.equal(await reply('once'), false)
  const [prompt] = confirm.mock.calls[0].arguments
  for (const detail of ['示例插件', '允许一次', '修复构建', 'bash', 'npm test', 'npm *'])
    assert.ok(prompt.includes(detail))
  confirm.mock.mockImplementationOnce(() => {
    host.d.permission.s = []
    return true
  })
  await assert.rejects(reply('once'), /已处理/)
  assert.equal(host.api.mock.callCount(), 0)
  assert.equal(host.attempts.size, 0)
})

test('a plugin cannot take over an in-flight manual reply', async (t) => {
  const { reply, host, key, confirm } = await approval(t)
  assert.equal(claimManual(host.attempts, key), true)
  await assert.rejects(reply('once'), /已处理/)
  assert.equal(host.api.mock.callCount(), 0)
  assert.equal(host.attempts.get(key).posting, true)
  assert.equal(confirm.mock.callCount(), 0)
})

test('a confirmed reply replaces pending checks but cannot race another manual or completed reply', async (t) => {
  const { reply, host, key } = await approval(t)
  const cancel = t.mock.fn()
  host.attempts.set(key, { cancel })
  const pending = Promise.withResolvers()
  host.api.mock.mockImplementationOnce(() => pending.promise)
  const result = reply('once')
  assert.equal(cancel.mock.callCount(), 1)
  assert.equal(claimManual(host.attempts, key), false)
  await assert.rejects(reply('reject'), /已处理/)
  pending.resolve(true)
  assert.equal(await result, true)
  assert.equal(claimManual(host.attempts, key), false)
  await assert.rejects(reply('once'), /已处理/)
  assert.equal(host.api.mock.callCount(), 1)
  assert.deepEqual(host.api.mock.calls[0].arguments, [
    '/permission/p%2F1/reply',
    { method: 'POST', body: { reply: 'once' } },
  ])
  assert.equal(host.reconcile.mock.callCount(), 1)
})

test('a failed rejection releases the lock and allows an explicit retry', async (t) => {
  const { reply, host, confirm, key } = await approval(t)
  host.api.mock.mockImplementationOnce(() => false)
  await assert.rejects(reply('reject'), /未接受/)
  assert.equal(host.attempts.get(key).failed, true)
  assert.equal(await reply('reject'), true)
  assert.equal(confirm.mock.callCount(), 2)
  assert.match(confirm.mock.calls[1].arguments[0], /拒绝/)
  assert.deepEqual(host.api.mock.calls[1].arguments[1].body, { reply: 'reject' })
})
