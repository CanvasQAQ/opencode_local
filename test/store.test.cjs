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
const raw = { host: 'demo', prefix: 'example-launcher' }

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
    /must-not-store|username|sshPort|secret/,
  )
  const changed = next.prepare({ ...p, host: 'other' })
  assert.equal(changed.connection.prefix, raw.prefix)
  assert.notEqual(changed.profile.id, p.id)
  next.forget(p.id)
  assert.equal(createStore(dir).read().profiles.length, 0)
})

test('preserves the prefix when automatic launch is disabled and scopes workspace metadata', (t) => {
  const { store } = setup(t)
  assert.throws(() => store.prepare({ host: 'demo' }), /前缀/)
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
  assert.equal(p.trustConfiguredModels, undefined)
  assert.deepEqual(p.workspace, workspace)
  assert.equal(store.read().theme, 'dark')
  assert.doesNotMatch(
    fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'),
    /secret|password|username|sshPort/,
  )
  assert.equal(createStore(dir).read().profiles[0].prefix, raw.prefix)
})

test('keeps unreadable legacy data recoverable and allows replacing the prefix without keychain access', (t) => {
  const { dir } = setup(t)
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
