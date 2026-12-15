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
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value).reverse(),
    decryptString: (buf) => buf.reverse().toString(),
  }
  return { safe, dir, store: createStore(dir, safe) }
}
const raw = {
  host: 'demo',
  username: 'svc',
  startService: true,
  prefix: 'fake-wrapper',
  password: 'secret-test',
}
test('stores only protected credentials and never returns them to the renderer', (t) => {
  const { store, dir, safe } = setup(t)
  const { profile } = store.prepare(raw)
  store.remember(profile)
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'), /fake-wrapper|secret-test/)
  const next = createStore(dir, safe)
  const p = next.read().profiles[0]
  assert.equal(p.hasSecret, true)
  assert.equal(p.secret, undefined)
  assert.equal(next.prepare(p).connection.prefix, raw.prefix)
  assert.equal(next.prepare(p).connection.password, raw.password)
  assert.throws(() => next.prepare({ ...p, host: 'other' }), /前缀/)
  assert.equal(next.prepare({ ...p, host: 'other', startService: false }).connection.password, '')
  assert.equal(next.prepare({ ...p, clearSecrets: true, startService: false }).connection.password, '')
  next.forget(p.id)
  assert.equal(createStore(dir, safe).read().profiles.length, 0)
})
test('no unprotected credential fallback, workspace metadata is scoped and narrow', (t) => {
  const { store, safe } = setup(t)
  safe.isEncryptionAvailable = () => false
  assert.throws(() => store.prepare(raw), /凭据存储/)
  const { profile } = store.prepare({ host: 'demo' })
  store.remember(profile)
  store.workspace(profile.id, {
    directory: '/项目',
    projects: ['/项目'],
    sessionID: 'ses_a',
    prompt: 'never-store',
  })
  assert.doesNotMatch(JSON.stringify(store.read()), /never-store/)
  assert.throws(() => store.workspace(profile.id, { directory: '/tmp', projects: ['/other'] }))
  assert.throws(() => store.workspace(profile.id, { projects: ['/safe/../bad'] }))
})
