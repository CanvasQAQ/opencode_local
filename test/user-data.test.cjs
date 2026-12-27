'use strict'
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { createLocalCache } = require('../desktop/local-cache.cjs')
const { createStore } = require('../desktop/store.cjs')
const { useExistingUserData } = require('../desktop/user-data.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'align-upgrade-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const dir = (name) => path.join(root, name)
  const put = (name, file) => {
    const target = path.join(dir(name), file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, '[]')
  }
  const paths = { appData: root, userData: dir('Align') }
  const app = Object.assign(new EventEmitter(), {
    name: 'Align',
    commandLine: { hasSwitch: () => false },
    getPath: (key) => paths[key],
    setPath: (key, value) => (paths[key] = value),
    setName: (name) => (app.name = name),
  })
  return { app, dir, put }
}

test('keeps a fresh install and explicitly selected data directories isolated', (t) => {
  const { app, dir, put } = fixture(t)
  useExistingUserData(app, 'darwin')
  assert.equal(app.getPath('userData'), dir('Align'))
  assert.deepEqual(fs.readdirSync(dir('')), [])
  put('OpenCode Local', 'profiles.json')
  app.setPath('userData', dir('custom'))
  useExistingUserData(app, 'darwin')
  assert.equal(app.getPath('userData'), dir('custom'))
  app.setPath('userData', dir('Align'))
  app.commandLine.hasSwitch = (key) => key === 'user-data-dir'
  useExistingUserData(app, 'darwin')
  assert.equal(app.getPath('userData'), dir('Align'))
  assert.equal(app.name, 'Align')
})

test('respects existing Align settings and prefers OpenCode Local over Chamber Local', (t) => {
  const { app, dir, put } = fixture(t)
  put('Chamber Local', 'profiles.json')
  put('OpenCode Local', 'plugins/index.json')
  useExistingUserData(app, 'win32')
  assert.equal(app.getPath('userData'), dir('OpenCode Local'))
  assert.equal(app.name, 'Align')
  assert.equal(app.listenerCount('will-finish-launching'), 0)
  app.setPath('userData', dir('Align'))
  put('Align', 'profiles.json')
  useExistingUserData(app, 'darwin')
  assert.equal(app.getPath('userData'), dir('Align'))
  assert.equal(app.name, 'Align')
})

test('an empty intermediate installation does not hide an older single-file plugin', (t) => {
  const { app, dir, put } = fixture(t)
  put('OpenCode Local', 'history-cache/history.sqlite')
  put('Chamber Local', 'permission.chamber-plugin')
  useExistingUserData(app, 'win32')
  assert.equal(app.getPath('userData'), dir('Chamber Local'))
})

for (const name of ['OpenCode Local', 'Chamber Local']) {
  test(`keeps the ${name} Keychain name during startup and reopens history and drafts in place`, async (t) => {
    const { app, dir } = fixture(t)
    const store = createStore(dir(name))
    const { profile } = store.prepare({ host: 'host', port: 4096 })
    store.remember(profile)
    const scope = { id: profile.id, directory: '/demo', sessionID: 'ses_test' }
    store.workspace(profile.id, { ...scope, projects: ['/demo'] })
    const connections = { requireHost() {} }
    const previous = createLocalCache({ dir: dir(name), store, connections })
    try {
      await previous.run({ action: 'draft', ...scope, text: '草稿' })
      await previous.run({
        action: 'save',
        ...scope,
        rows: [{ id: 'm1', role: 'user', created: 1, text: '历史' }],
      })
    } finally {
      await previous.close()
    }
    useExistingUserData(app, 'darwin')
    assert.equal(app.name, name)
    assert.equal(app.getPath('userData'), dir(name))
    app.emit('will-finish-launching')
    assert.equal(app.name, 'Align')
    const data = app.getPath('userData')
    const reopened = createLocalCache({ dir: data, store: createStore(data), connections })
    try {
      assert.equal((await reopened.run({ action: 'read', ...scope })).rows[0].text, '历史')
      assert.equal((await reopened.run({ action: 'drafts', ...scope }))[0].text, '草稿')
      assert.deepEqual(fs.readdirSync(dir('')), [name])
    } finally {
      await reopened.close()
    }
  })
}
