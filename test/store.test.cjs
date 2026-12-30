const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createStore } = require('../desktop/store.cjs')

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const safe = {
    decryptString: (buf) => buf.reverse().toString(),
  }
  return { safe, dir, store: createStore(dir, safe) }
}
const raw = { host: 'demo', port: 4096, prefix: 'example-launcher' }

test('local display name is global, resettable and separate from SSH identities', (t) => {
  t.mock.method(os, 'userInfo', () => ({ username: 'local-login' }))
  const { store, dir } = setup(t)
  const setName = (value) => store.preference({ key: 'displayName', value })
  const read = () => createStore(dir).read().preferences
  assert.equal(read().displayName, '')
  assert.equal(read().defaultDisplayName, 'local-login')
  setName('  林 ✨  ')
  const profile = store.remember(store.prepare({ ...raw, user: 'remote-login' }).profile)
  assert.equal(read().displayName, '林 ✨')
  assert.equal(store.read().profiles[0].user, 'remote-login')
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'), /local-login/)
  for (const value of [null, false, 'x'.repeat(65), 'a\nb', 'a\u202eb'])
    assert.throws(() => setName(value), /本地显示名/)
  assert.throws(() => store.preference({ key: 'defaultDisplayName', value: 'fake' }))
  store.forget(profile.id)
  assert.equal(read().displayName, '林 ✨')
  setName('  ')
  assert.equal(read().displayName, '')
  assert.equal(read().defaultDisplayName, 'local-login')
})

test('invalid saved display preferences or unavailable account info do not block startup', (t) => {
  t.mock.method(os, 'userInfo', () => {
    throw Error('unavailable')
  })
  const { dir } = setup(t)
  const preferences = { displayName: {}, statusLayout: [null], restore: false }
  fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify({ profiles: [], preferences }))
  const saved = createStore(dir).read().preferences
  assert.equal(saved.displayName, '')
  assert.equal(saved.defaultDisplayName, '本地用户')
  assert.deepEqual(saved.statusLayout, [])
  assert.equal(saved.restore, false)
})

test('status layout retains ordered plugin item keys and visibility, not plugin data', (t) => {
  const { store, dir } = setup(t)
  const save = (value) => store.preference({ key: 'statusLayout', value })
  const read = () => createStore(dir).read().preferences.statusLayout
  const item = { key: 'demo-plugin/build', hidden: false }
  const other = { key: 'other.plugin/build', hidden: true }
  save([other, { ...item, tooltip: 'temporary' }])
  assert.deepEqual(read(), [other, item])
  for (const invalid of [
    null,
    {},
    [null],
    [item, item],
    [{ ...item, hidden: 0 }],
    [{ key: 'bad' }],
    ...['bad', 'a/', 'a/b/c', 'a/__proto__', 'b b/c'].map((key) => [{ ...item, key }]),
    Array.from({ length: 257 }, (_, i) => ({ ...item, key: 'demo/item' + i })),
  ])
    assert.throws(() => save(invalid), /插件状态项/)
  assert.deepEqual(read(), [other, item])
  save([])
  assert.deepEqual(read(), [])
})

test('connection timeout defaults to 30 seconds and persists only supported choices', (t) => {
  const { dir, store } = setup(t)
  const setTimeoutPreference = (value) => store.preference({ key: 'connectionTimeout', value })
  assert.equal(store.connectionTimeout(), 30)
  for (const seconds of [15, 30, 60, 120]) {
    setTimeoutPreference(seconds)
    assert.equal(store.connectionTimeout(), seconds)
    assert.equal(createStore(dir).read().preferences.connectionTimeout, seconds)
  }
  for (const invalid of [0, 45, 121, 60.5, '60', true, null])
    assert.throws(() => setTimeoutPreference(invalid), /连接等待时间无效/)
  assert.equal(store.connectionTimeout(), 120)
  assert.equal(createStore(dir).connectionTimeout(), 120)
})

test('missing or invalid saved connection timeouts preserve unrelated preferences', (t) => {
  const { dir } = setup(t)
  for (const connectionTimeout of [undefined, '60', 45]) {
    const preferences = { restore: false, connectionTimeout }
    fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify({ profiles: [], preferences }))
    const saved = createStore(dir).read().preferences
    assert.equal(saved.connectionTimeout, 30)
    assert.equal(saved.restore, false)
  }
})

test('sidebar width survives restarts and can return to the responsive default', (t) => {
  const { dir, store } = setup(t)
  const resize = (value) => store.preference({ key: 'sidebarWidth', value })
  const read = () => createStore(dir).read().preferences.sidebarWidth
  assert.equal(read(), null)
  for (const width of [208, 520, 324]) {
    resize(width)
    assert.equal(read(), width)
  }
  for (const width of [207, 521, 234.5, '300', false]) assert.throws(() => resize(width))
  assert.equal(read(), 324)
  resize(null)
  assert.equal(read(), null)
})

test('local history defaults to 256 MiB on fresh installs and upgrades without a preference', (t) => {
  const { dir, store } = setup(t)
  assert.equal(store.read().cacheLimit, 256)
  const file = path.join(dir, 'profiles.json')
  const legacy = { theme: 'dark', profiles: [{ id: 'saved', ...raw }] }
  fs.writeFileSync(file, JSON.stringify(legacy))
  const upgraded = createStore(dir)
  assert.equal(upgraded.read().cacheLimit, 256)
  assert.equal(upgraded.read().profiles[0].id, 'saved')
  assert.equal(upgraded.read().theme, 'dark')
  for (const limit of [64, 512, 0]) {
    upgraded.cacheLimit(limit)
    assert.equal(createStore(dir).read().cacheLimit, limit)
  }
  fs.writeFileSync(file, JSON.stringify({ ...legacy, cacheLimit: 'invalid' }))
  assert.equal(createStore(dir).read().cacheLimit, 0)
})

test('a failed settings write keeps the active history preference in sync with disk', (t) => {
  const { dir, store } = setup(t)
  store.cacheLimit(0)
  fs.mkdirSync(path.join(dir, 'profiles.json.tmp'))
  assert.throws(() => store.cacheLimit(256))
  assert.equal(store.read().cacheLimit, 0)
  assert.equal(createStore(dir).read().cacheLimit, 0)
})

test('restores a visible prefix, defaults to automatic startup and ignores removed connection fields', (t) => {
  const { store, dir } = setup(t)
  const { profile, connection } = store.prepare({
    ...raw,
    username: 'unused',
    password: 'must-not-store',
    sshPort: 2222,
  })
  assert.equal(profile.startService, true)
  assert.equal(profile.auto, true)
  assert.equal(profile.trustConfiguredModels, undefined)
  assert.deepEqual(connection, {
    host: 'demo',
    user: '',
    sshPort: 2222,
    autoPort: false,
    port: 4096,
    prefix: raw.prefix,
    startService: true,
  })
  store.remember(profile)
  const next = createStore(dir)
  const p = next.read().profiles[0]
  assert.equal(p.prefix, raw.prefix)
  assert.deepEqual(next.prepare(p).connection, connection)
  assert.doesNotMatch(
    fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'),
    /must-not-store|username|secret/,
  )
  const changed = next.prepare({ ...p, host: 'other' })
  assert.equal(changed.connection.prefix, raw.prefix)
  assert.notEqual(changed.profile.id, p.id)
  next.forget(p.id)
  assert.equal(createStore(dir).read().profiles.length, 0)
})

test('preserves the prefix when automatic launch is disabled and scopes workspace metadata', (t) => {
  const { store } = setup(t)
  const { profile } = store.prepare({
    ...raw,
    startService: false,
    auto: false,
  })
  store.remember(profile)
  assert.equal(store.prepare(profile).connection.startService, false)
  assert.equal(store.read().profiles[0].prefix, raw.prefix)
  assert.equal(store.read().profiles[0].auto, false)
  store.workspace(profile.id, {
    directory: '/项目',
    projects: ['/项目'],
    sessionID: 'ses_a',
    prompt: 'never-store',
  })
  assert.doesNotMatch(JSON.stringify(store.read()), /never-store/)
  assert.equal(store.prepare(store.read().profiles[0]).profile.workspace.directory, '/项目')
  assert.throws(() => store.workspace(profile.id, { directory: '/tmp', projects: ['/other'] }))
  assert.throws(() => store.workspace(profile.id, { projects: ['/safe/../bad'] }))
})

test('migrates encrypted prefixes without retaining obsolete passwords or losing workspace and preferences', (t) => {
  const { dir, safe } = setup(t)
  const workspace = {
    projects: ['/demo'],
    directory: '/demo',
    sessionID: 'ses_demo',
  }
  const legacy = {
    id: 'legacy',
    ...raw,
    prefix: undefined,
    user: '',
    port: 4096,
    username: 'old-name',
    sshPort: 2222,
    auto: false,
    startService: false,
    trustConfiguredModels: true,
    workspace,
    secret: Buffer.from(JSON.stringify({ prefix: raw.prefix, password: 'old-password' }))
      .reverse()
      .toString('base64'),
  }
  fs.writeFileSync(
    path.join(dir, 'profiles.json'),
    JSON.stringify({ theme: 'dark', profiles: [legacy] }),
  )
  const store = createStore(dir, safe)
  const p = store.read().profiles[0]
  assert.equal(p.id, legacy.id)
  assert.equal(p.prefix, raw.prefix)
  assert.equal(p.auto, false)
  assert.equal(p.startService, false)
  assert.equal(p.sshPort, 2222)
  assert.equal(store.prepare(p).connection.port, 4096)
  assert.equal(store.prepare(p).connection.autoPort, false)
  assert.equal(p.trustConfiguredModels, undefined)
  assert.deepEqual(p.workspace, workspace)
  assert.equal(store.read().theme, 'dark')
  assert.doesNotMatch(
    fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'),
    /secret|password|username/,
  )
  assert.equal(createStore(dir).read().profiles[0].prefix, raw.prefix)
})

test('keeps unreadable legacy data recoverable and allows replacing the prefix without keychain access', (t) => {
  const { dir, safe } = setup(t)
  const secret = Buffer.from(JSON.stringify({ prefix: raw.prefix }))
    .reverse()
    .toString('base64')
  fs.writeFileSync(
    path.join(dir, 'profiles.json'),
    JSON.stringify({
      theme: 'system',
      profiles: [
        {
          id: 'legacy',
          host: raw.host,
          user: '',
          port: 4096,
          startService: true,
          secret,
        },
      ],
    }),
  )
  const store = createStore(dir, {
    decryptString() {
      throw Error('temporarily unavailable')
    },
  })
  const p = store.read().profiles[0]
  assert.equal(p.secret, undefined)
  assert.equal(p.prefixUnavailable, true)
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, 'profiles.json'))).profiles[0].secret,
    secret,
  )
  assert.throws(() => store.prepare(p), /重新填写/)
  const readonly = store.prepare({ ...p, startService: false })
  assert.equal(readonly.connection.prefixUnavailable, true)
  store.remember(readonly.profile)
  assert.equal(createStore(dir, safe).read().profiles[0].prefix, raw.prefix)
  store.remember(store.prepare({ ...p, prefix: 'replacement' }).profile)
  assert.doesNotMatch(
    fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'),
    /secret|prefixUnavailable/,
  )
  assert.equal(createStore(dir).read().profiles[0].prefix, 'replacement')
})

test('plugin preferences stay private and scoped to connection and current project', (t) => {
  const { store, dir } = setup(t)
  const a = store.prepare({ host: 'one', prefix: 'launcher' }).profile
  const b = store.prepare({ host: 'two', prefix: 'launcher' }).profile
  const plugin = 'permission-review'
  const ctx = { projects: ['/a', '/b'], directory: '/a' }
  for (const profile of [a, b]) {
    store.remember(profile)
    store.workspace(profile.id, ctx)
  }
  const data = { id: a.id, directory: '/a' }
  const value = { commands: ['npm run lint'] }
  store.settings(plugin, { ...data, value })
  const restored = createStore(dir)
  const profile = restored.read().profiles.find((p) => p.id === a.id)
  assert.equal(profile.pluginSettings, undefined)
  restored.remember(restored.prepare(profile).profile)
  assert.deepEqual(restored.settings(plugin, data).value, value)
  assert.equal(restored.settings(plugin, { ...data, id: b.id }).value, undefined)
  restored.workspace(a.id, { ...ctx, directory: '/b' })
  assert.throws(() => restored.settings(plugin, data))
  assert.equal(restored.settings(plugin, { ...data, directory: '/b' }).value, undefined)
  assert.throws(() => restored.settings(plugin, { ...data, id: 'missing' }))
})

test('host-only chooses automatic ports and keeps the verified port tied to the exact SSH account', (t) => {
  const { store, dir } = setup(t)
  const { connection, profile } = store.prepare({ host: 'dev_alias' })
  assert.deepEqual(connection, {
    host: 'dev_alias',
    user: '',
    sshPort: undefined,
    port: undefined,
    autoPort: true,
    prefix: '',
    startService: true,
  })
  store.remember({ ...profile, port: 31789 })
  const saved = createStore(dir).read().profiles[0]
  const workspace = { projects: ['/a'], directory: '/a', sessionID: 'ses_a' }
  store.workspace(saved.id, workspace)
  for (const form of [
    saved,
    { id: saved.id, host: saved.host, port: '' },
    { ...saved, port: 9999 },
  ]) {
    const request = store.prepare(form)
    assert.equal(request.connection.port, 31789)
    assert.equal(request.profile.id, saved.id)
    assert.deepEqual(request.profile.workspace, workspace)
  }
  for (const change of [{ user: 'other' }, { host: 'other' }, { sshPort: '2222' }]) {
    const request = store.prepare({ ...saved, ...change })
    assert.notEqual(request.profile.id, saved.id)
    assert.equal(request.connection.port, undefined)
    assert.deepEqual(request.profile.workspace.projects, [])
  }
  store.service({ ...saved, port: 52431 }, false)
  store.service({ ...saved, port: 52431 }, true)
  const stopped = createStore(dir).read().profiles[0]
  assert.deepEqual(stopped.workspace, workspace)
  assert.equal(stopped.port, 52431)
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.auto, true)
  assert.equal(stopped.startService, true)
  assert.equal(store.prepare(stopped).connection.resume, true)
  store.service({ ...saved, port: 52431 }, false)
  assert.equal(createStore(dir).read().profiles[0].stopped, false)
})

test('explicit ports are validated individually and remain pinned across reconnect', (t) => {
  const { store } = setup(t)
  for (const field of ['sshPort', 'port'])
    for (const invalid of [0, 65536, '2e3', 'NaN', '1 -F', [], true])
      assert.throws(() => store.prepare({ ...raw, [field]: invalid }), /端口/)
  const { profile } = store.prepare({ host: 'server', user: 'user', sshPort: '22', port: '4567' })
  store.remember(profile)
  const { connection } = store.prepare(store.read().profiles[0])
  assert.equal(connection.sshPort, 22)
  assert.equal(connection.port, 4567)
  assert.equal(connection.autoPort, false)
  assert.equal(connection.prefix, '')
})

test('switching from a pinned port to automatic keeps workspace and plugin settings only for the same service', (t) => {
  const { store } = setup(t)
  const { profile } = store.prepare({ ...raw, port: 52301 })
  store.remember(profile)
  const workspace = { projects: ['/project'], directory: '/project', sessionID: 'ses_a' }
  store.workspace(profile.id, workspace)
  const settings = { id: profile.id, directory: workspace.directory }
  store.settings('sample', { ...settings, value: { valid: true } })
  const request = store.prepare({ ...profile, port: '' })
  assert.equal(request.connection.port, 52301)
  assert.equal(request.connection.autoPort, true)
  const changed = store.remember({ ...request.profile, port: 52302 })
  assert.notEqual(changed.id, profile.id)
  assert.deepEqual(changed.workspace.projects, [])
  const retained = store.remember(request.profile)
  assert.equal(retained.id, profile.id)
  assert.deepEqual(retained.workspace, workspace)
  assert.deepEqual(store.settings('sample', settings).value, { valid: true })
})

test('stopping from a fresh form suppresses every matching history entry even after app exit', (t) => {
  const { store, dir } = setup(t)
  const others = [{ user: 'other' }, { host: 'other' }, { sshPort: '22' }, { port: 4097 }]
  for (const patch of [...others, {}, {}])
    store.remember(store.prepare({ ...raw, ...patch }).profile)
  const fresh = store.prepare({ ...raw, startService: false }).profile
  store.service(fresh, true)
  const restored = createStore(dir)
  const profiles = restored.read().profiles
  assert.deepEqual(
    profiles.map((p) => !!p.stopped),
    [true, true, false, false, false, false],
  )
  assert.ok(profiles.every((p) => p.auto && p.startService))
  restored.service(profiles[0], false)
  assert.ok(
    createStore(dir)
      .read()
      .profiles.every((p) => !p.stopped),
  )
})

test('restoring a slow connection cannot overwrite recent offline selections or a removed directory', (t) => {
  const { dir, store } = setup(t)
  const a = store.remember(store.prepare(raw).profile)
  const b = store.remember(store.prepare({ ...raw, host: 'another' }).profile)
  store.opened(a.id, true)
  store.opened(b.id, true)
  store.workspace(a.id, {
    directory: '/active',
    sessionID: 'ses_a',
    projects: ['/active', '/other', '/removed'],
  })
  const pending = store.prepare(a).profile
  store.workspace(a.id, {
    focus: true,
    directory: '/other',
    sessionID: 'ses_b',
    projects: ['/active', '/other'],
    selections: [
      ['/active', 'ses_a'],
      ['/removed', 'ses_c'],
    ],
  })
  store.remember(pending)
  store.opened(b.id, true)
  const data = createStore(dir).read()
  assert.deepEqual(data.resumeHosts, [a.id, b.id])
  assert.deepEqual(data.profiles.find((p) => p.id === a.id).workspace, {
    projects: ['/active', '/other'],
    directory: '/other',
    sessionID: 'ses_b',
    selections: [['/active', 'ses_a']],
  })
  store.forget(a.id)
  assert.deepEqual(createStore(dir).read().resumeHosts, [b.id])
})

test('preserves project layout, focused offline host, alias and pending hints separately from resume eligibility', (t) => {
  const { dir, store } = setup(t)
  const a = store.remember(store.prepare({ ...raw, alias: '开发机' }).profile)
  const b = store.remember(store.prepare({ ...raw, host: 'test' }).profile)
  for (const { id } of [a, b]) {
    store.workspace(id, { projects: ['/demo'], directory: '/demo' })
    store.opened(id, true)
  }
  const order = [b.id + '\0/demo', a.id + '\0/demo']
  store.preference({ key: 'order', value: [...order, 'unknown'] })
  store.preference({ key: 'folded', value: [order[1], 'unknown'] })
  assert.equal(store.read().preferences.projectsCollapsed, false)
  store.preference({ key: 'projectsCollapsed', value: true })
  store.preference({
    key: 'pending',
    id: a.id,
    value: [
      ['/demo', ['ses_running']],
      ['/gone', ['old']],
    ],
  })
  store.preference({ key: 'requests', value: false })
  store.preference({ key: 'restore', value: false })
  store.preference({ key: 'auto', value: false, id: a.id })
  store.preference({ key: 'alias', value: '  办公  ', id: a.id })
  store.opened(a.id, false)
  store.workspace(a.id, { projects: ['/demo'], directory: '/demo', focus: true })
  const saved = createStore(dir).read()
  assert.equal(saved.lastHost, a.id)
  assert.deepEqual(saved.resumeHosts, [b.id])
  assert.deepEqual(saved.preferences.order, order)
  assert.deepEqual(saved.preferences.folded, [order[1]])
  assert.equal(saved.preferences.projectsCollapsed, true)
  assert.equal(saved.preferences.restore, false)
  assert.equal(saved.preferences.requests, false)
  assert.equal(saved.preferences.completions, true)
  assert.equal(saved.preferences.downloads, true)
  const host = saved.profiles.find((p) => p.id === a.id)
  assert.deepEqual(host.pending, [['/demo', ['ses_running']]])
  assert.equal(host.alias, '办公')
  assert.equal(host.auto, false)
  assert.equal(store.prepare(host).profile.id, a.id)
  assert.throws(() => store.preference({ key: 'alias', id: a.id, value: 'bad\nalias' }))
  assert.throws(() => store.preference({ key: 'requests', value: 0 }))
  assert.throws(() => store.preference({ key: 'host', id: b.id, value: 'another' }))
  store.workspace(a.id, { projects: [] })
  assert.deepEqual(store.read().preferences.folded, [])
  assert.deepEqual(store.read().profiles.find((p) => p.id === a.id).pending, [])
  store.forget(a.id)
  assert.deepEqual(store.read().preferences.order, [order[0]])
  assert.equal(store.read().lastHost, undefined)
})

test('failed connection writes do not leak stop flags, open hosts or changed ports into memory', (t) => {
  const { store, dir } = setup(t)
  const saved = store.remember({ ...store.prepare({ host: 'sample' }).profile, port: 42120 })
  const snapshot = store.read()
  fs.mkdirSync(path.join(dir, 'profiles.json.tmp'))
  for (const action of [
    () => store.beginStop(saved),
    () => store.opened(saved.id, true),
    () => store.service(saved, true),
    () => store.service({ ...saved, port: 42121 }, false),
    () => store.remember({ ...saved, port: 42121 }),
  ]) {
    assert.throws(action)
    assert.deepEqual(store.read(), snapshot)
    assert.deepEqual(createStore(dir).read(), snapshot)
  }
})
