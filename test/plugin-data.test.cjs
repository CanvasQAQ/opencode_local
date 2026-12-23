'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createStore } = require('../desktop/store.cjs')
const { pluginData } = require('../desktop/plugin-data.cjs')
const { startServer } = require('../desktop/server.cjs')

const worker = {
  runtime: 'worker',
  id: 'notes',
  permissions: ['storage'],
  settings: [
    { key: 'label', type: 'text', default: '草稿' },
    { key: 'show', type: 'boolean', default: false },
  ],
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-data-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = createStore(dir)
  const workspace = { directory: '/a', projects: ['/a', '/b'] }
  const ids = ['one', 'two'].map((host) => {
    const { profile } = store.prepare({ host, prefix: 'launcher' })
    store.remember(profile)
    store.workspace(profile.id, workspace)
    return profile.id
  })
  const scope = { id: ids[0], directory: '/a' }
  const client =
    (plugin = worker, target = scope, db = store) =>
    (method, ...args) =>
      pluginData(plugin, { ...target, action: 'data', method, args }, db)
  return { dir, store, ids, workspace, scope, client }
}

test('worker data stays scoped by connection, project and plugin identity', async (t) => {
  const { dir, store, ids, workspace, scope, client } = setup(t)
  const call = client()
  const state = { count: 3, labels: ['x', 'y'] }
  await call('storage.set', 'notes.count', state)
  await call('settings.save', { label: 'my label', show: true })
  const restored = client(worker, scope, createStore(dir))
  assert.deepEqual(await restored('storage.get', 'notes.count'), {
    value: state,
  })
  assert.deepEqual(await restored('settings.get', 'label'), {
    value: 'my label',
  })
  assert.ok(store.read().profiles.every((p) => p.pluginSettings === undefined))
  for (const other of [
    client({ ...worker, id: 'other' }),
    client(worker, { ...scope, id: ids[1] }),
  ]) {
    assert.equal((await other('storage.get', 'notes.count')).value, undefined)
    assert.equal((await other('settings.get', 'show')).value, false)
  }
  store.workspace(scope.id, { ...workspace, directory: '/b' })
  await assert.rejects(call('storage.get', 'notes.count'), /项目/)
  const next = client(worker, { ...scope, directory: '/b' })
  assert.equal((await next('storage.get', 'notes.count')).value, undefined)
  assert.equal((await next('settings.get', 'label')).value, '草稿')
})

test('worker data reads both legacy slots and writes updates to one scoped slot', async (t) => {
  const { dir, store, scope, workspace, ids, client } = setup(t)
  const legacy = {
    settings: { label: '旧标签', show: true },
    storage: { draft: '草稿', count: 3 },
  }
  store.settings('signed:notes', { ...scope, value: legacy })
  const call = client()
  assert.deepEqual(await call('settings.list'), { value: legacy.settings })
  assert.equal((await call('storage.get', 'draft')).value, '草稿')
  for (const other of [
    client({ ...worker, id: 'other' }),
    client(worker, { ...scope, id: ids[1] }),
  ]) {
    assert.equal((await other('storage.get', 'draft')).value, undefined)
    assert.equal((await other('settings.get', 'show')).value, false)
  }
  const settings = { label: '', show: false }
  await call('settings.save', settings)
  await call('storage.set', 'count', null)
  const restored = createStore(dir)
  const updated = client(worker, scope, restored)
  assert.deepEqual(await updated('settings.list'), { value: settings })
  assert.equal((await updated('storage.get', 'count')).value, null)
  assert.equal((await updated('storage.get', 'draft')).value, '草稿')
  assert.deepEqual(restored.settings('signed:notes', scope).value, legacy)
  assert.deepEqual(restored.settings('worker:notes', scope).value, {
    settings,
    storage: { count: null },
  })
  store.workspace(scope.id, { ...workspace, directory: '/b' })
  const next = client(worker, { ...scope, directory: '/b' })
  assert.equal((await next('storage.get', 'draft')).value, undefined)
  assert.equal((await next('settings.get', 'label')).value, '草稿')
})

test('workers only see declared settings, enforce types and keep storage capability-gated', async (t) => {
  const { store, scope, client } = setup(t)
  const call = client({ ...worker, permissions: [] })
  assert.deepEqual(await call('settings.list'), {
    value: { label: '草稿', show: false },
  })
  await call('settings.save', { label: '更新', show: true, extra: 'unknown' })
  for (const invalid of [
    { label: 4, show: true },
    { label: '', show: 'yes' },
    { label: 'x'.repeat(4097), show: false },
  ])
    await assert.rejects(call('settings.save', invalid), /设置/)
  assert.deepEqual(await call('settings.list'), {
    value: { label: '更新', show: true },
  })
  await assert.rejects(call('settings.get', 'extra'), /未声明/)
  await assert.rejects(call('storage.get', 'test'), /未授权/)
  await assert.rejects(call('storage.set', 'test', 42), /未授权/)
  await assert.rejects(call('arbitrary.method'), /未授权/)
  await assert.rejects(pluginData(worker, { ...scope, action: 'settings' }, store), /无效/)
  for (const key of ['constructor', '__proto__', '../other', '', 'a'.repeat(101)])
    await assert.rejects(client()('storage.set', key, 'x'), /未授权/)
  await assert.rejects(client()('storage.set', 'test', 'a'.repeat(256001)), /过大/)
  assert.equal((await client()('storage.get', 'test')).value, undefined)
})

test('native approval settings stay in the legacy project slot and reject worker operations', async (t) => {
  const { store, scope, client } = setup(t)
  const plugin = { runtime: 'native', id: 'permission-review' }
  const rules = { enabled: false, commands: ['git status'] }
  store.settings(plugin.id, { ...scope, value: rules })
  const loaded = await pluginData(plugin, { ...scope, action: 'settings' }, store)
  assert.deepEqual(loaded.value, rules)
  await assert.rejects(client(plugin)('storage.get', 'commands'), /无效/)
})

test('file exports require a grant, safe text name, user selection and unchanged scope', async (t) => {
  const { store, scope, dir } = setup(t)
  const pathA = path.join(dir, 'chosen.md')
  fs.writeFileSync(pathA, 'keep')
  const save = ({
    name = 'report.md',
    text = '测试',
    permissions = ['file.save'],
    choose = () => assert.fail('must not prompt'),
    valid = () => true,
  }) =>
    pluginData(
      { ...worker, permissions },
      { ...scope, action: 'data', method: 'files.save', args: [name, text] },
      store,
      choose,
      valid,
    )
  await assert.rejects(save({ permissions: [] }), /未授权/)
  for (const name of ['../other.txt', 'dir\\other.txt', 'CON.txt', 'report.js', 'test.txt.exe'])
    await assert.rejects(save({ name }), /文本文件/)
  await assert.rejects(save({ text: '多'.repeat(1500000) }), /4 MB/)
  assert.deepEqual(await save({ choose: () => null }), { canceled: true })
  await assert.rejects(save({ choose: () => pathA + '.html' }), /扩展名/)
  await assert.rejects(save({ choose: () => pathA, valid: () => false }), /已变化/)
  assert.equal(fs.readFileSync(pathA, 'utf8'), 'keep')
  assert.deepEqual(
    await save({
      choose: (name) => {
        assert.equal(name, 'report.md')
        return pathA
      },
    }),
    { saved: true },
  )
  assert.equal(fs.readFileSync(pathA, 'utf8'), '测试')
  assert.deepEqual(fs.readdirSync(dir).sort(), ['chosen.md', 'profiles.json'])
})

test('worker scripts require authenticated worker requests and never load through renderer asset URLs', async (t) => {
  // A clean checkout has no renderer bundle. Substitute only its three static files.
  const build = path.resolve(__dirname, '../build')
  const read = fs.readFileSync
  const shim = t.mock.method(fs, 'readFileSync', (file, ...args) =>
    typeof file === 'string' && path.dirname(file) === build
      ? Buffer.from('fixture')
      : read(file, ...args),
  )
  const digest = 'a'.repeat(64)
  const script = 'function activate(api) { /* worker fixture */ }'
  const server = await startServer(
    () => null,
    () => null,
    (hash) => (hash === digest ? script : undefined),
  )
  shim.mock.restore()
  t.after(() => server.close())
  const route = '/plugin-worker/' + digest + '.js'
  const headers = {
    'x-chamber-local': server.token,
    'sec-fetch-dest': 'worker',
  }
  const get = (extra = {}, resource = route, method = 'GET') =>
    fetch(server.origin + resource, {
      headers: { ...headers, ...extra },
      method,
    })
  for (const dest of ['script', 'document', 'sharedworker', ''])
    assert.equal((await get({ 'sec-fetch-dest': dest })).status, 403)
  assert.equal((await get({ 'x-chamber-local': '' })).status, 403)
  assert.equal((await get({ origin: 'https://example.invalid' })).status, 403)
  assert.equal((await get({}, route, 'POST')).status, 403)
  assert.equal((await get({}, '/plugin/' + digest + '.js')).status, 404)
  assert.equal((await get({}, '/plugin-worker/' + 'b'.repeat(64) + '.js')).status, 404)
  const response = await get()
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^text\/javascript/)
  for (const directive of ['default-src', 'connect-src', 'worker-src', 'script-src'])
    assert.ok(response.headers.get('content-security-policy').includes(directive + " 'none'"))
  const source = await response.text()
  assert.ok(source.includes(script))
  assert.ok(!source.includes(server.token))
})
