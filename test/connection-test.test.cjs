'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createStore } = require('../desktop/store.cjs')
const { createConnectionLog } = require('../desktop/connection-log.cjs')
const { createConnectionTests } = require('../desktop/connection-test.cjs')
const { ConnectionError, SshConnection } = require('../desktop/ssh.cjs')

const form = {
  host: 'private-host',
  user: 'private-user',
  sshPort: '2222',
  port: '4096',
  alias: 'private-alias',
  prefix: '/private/launcher',
  startService: true,
}

function healthy() {
  return {
    async diagnose(connection, trace) {
      await trace('health', (step) => Object.assign(step, { status: 200, healthy: true }))
    },
    async disconnect() {},
  }
}

function fixture(t, createSSH = healthy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'align-diagnose-'))
  const store = createStore(dir)
  const log = createConnectionLog(dir)
  t.after(() => {
    log.flush()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const tests = createConnectionTests({ store, log, appVersion: '1.2.3-private', createSSH })
  return { tests, store, log, profiles: path.join(dir, 'profiles.json') }
}

test('reports safe progress and typed failures without saving the submitted profile', async (t) => {
  let received, timeout
  let disconnected = 0
  const { tests, store, log, profiles } = fixture(t, (seconds) => ({
    async diagnose(connection, trace) {
      received = connection
      timeout = seconds
      await trace('config', (step) => Object.assign(step, { port: 2222, raw: 'private-config' }))
      await trace('login', () => {
        throw new ConnectionError('SSH_AUTH', 'private-ssh-stderr', 'login', 255)
      })
      await trace('health', null)
      await trace('cleanup', () => {
        throw Error('private-transport-error')
      })
    },
    async disconnect() {
      disconnected++
    },
  }))
  store.preference({ key: 'connectionTimeout', value: 60 })
  const original = fs.readFileSync(profiles, 'utf8')
  const updates = []
  const report = await tests.run({ id: 1, form }, (value) => updates.push(value))
  assert.deepEqual(received, store.prepare(form).connection)
  assert.equal(timeout, 60)
  assert.equal(disconnected, 1)
  assert.equal(report.result, 'error')
  assert.deepEqual(
    report.steps.map((s) => s.state),
    ['ok', 'error', 'skipped', 'error'],
  )
  assert.match(report.text, /timeout=60.*userSet=true.*startService=true.*prefixSet=true/)
  assert.match(report.text, /stage=login .*exitCode=255.*reason=SSH_AUTH/)
  assert.match(report.text, /stage=cleanup .*reason=TEST_FAILED/)
  assert.equal(updates[0].steps[0].state, 'running')
  assert.ok(updates.every((value) => value.result === 'running'))
  assert.deepEqual(updates.at(-1).steps, report.steps)
  assert.doesNotMatch(JSON.stringify([updates, report]), /private/i)
  assert.deepEqual(store.read().profiles, [])
  assert.equal(fs.readFileSync(profiles, 'utf8'), original)
  assert.deepEqual(log.read().entries, [])
})

test('rejects malformed requests and handles preparation and local SSH validation before spawn', async (t) => {
  let created = 0
  let spawned = 0
  const { tests, store, profiles } = fixture(t, () => {
    created++
    return new SshConnection({
      spawn() {
        spawned++
        throw Error('private-unexpected-spawn')
      },
    })
  })
  for (const request of [
    { id: 0, form },
    { id: '1', form },
    { id: 1, form: null },
  ])
    assert.ok((await tests.run(request)).error)
  assert.equal(created, 0)
  for (const [change, reason] of [
    [{ sshPort: '65536' }, 'INVALID_PROFILE'],
    [{ host: '-private-option' }, 'INVALID_HOST'],
    [{ user: 'private user' }, 'INVALID_USER'],
    [{ prefix: 'private command' }, 'INVALID_PREFIX'],
  ]) {
    const result = await tests.run({ id: 1, form: { ...form, ...change } })
    assert.equal(result.result, 'error')
    assert.equal(result.steps.length, 1)
    assert.equal(result.steps[0].stage, 'config')
    assert.match(result.text, new RegExp('reason=' + reason))
    assert.doesNotMatch(JSON.stringify(result), /private/i)
  }
  assert.equal(spawned, 0)
  assert.deepEqual(store.read().profiles, [])
  assert.equal(fs.existsSync(profiles), false)
})

test('only the last matching attempt or the explicit log ID contributes to the report', async (t) => {
  const { tests, store, log, profiles } = fixture(t)
  const { id } = store.remember(store.prepare(form).profile)
  const original = fs.readFileSync(profiles, 'utf8')
  log.record({ id, stage: 'launch', reason: 'LAUNCH_EXIT', message: 'private-old' })
  log.record({ id, stage: 'connection', message: '开始连接' })
  log.record({ id, stage: 'login', reason: 'SSH_AUTH', message: 'private-login' })
  log.record({
    id: 'private-other',
    stage: 'request',
    reason: 'HTTP_500',
    message: 'private-other',
  })
  const run = (change, logID) => tests.run({ id: 1, form: { ...form, id, ...change }, logID })
  const same = await run({ user: ' private-user ', alias: 'renamed', sshPort: 2222 })
  assert.equal(same.result, 'ok')
  assert.match(same.text, /reason=SSH_AUTH/)
  assert.doesNotMatch(same.text, /LAUNCH_EXIT|HTTP_500|private/)
  assert.ok(!same.text.includes(id))
  for (const change of [
    { id: undefined },
    { user: '' },
    { user: 'new' },
    { user: 'new', autoPort: true },
    { host: 'new' },
    { sshPort: 22 },
    { port: 4097 },
  ]) {
    const report = await run(change)
    assert.doesNotMatch(report.text, /^at=/m)
    if (change.user !== undefined) assert.match(report.text, /previousUserChanged=true/)
  }
  const explicit = await run({}, 'private-other')
  assert.match(explicit.text, /reason=HTTP_500/)
  assert.doesNotMatch(explicit.text, /SSH_AUTH|LAUNCH_EXIT|private/)
  assert.doesNotMatch((await run({}, 'unknown-attempt')).text, /^at=/m)
  assert.equal(fs.readFileSync(profiles, 'utf8'), original)
  assert.equal(log.read().entries.length, 4)
})

for (const operation of ['cancel', 'close']) {
  test(operation + ' cancels once, cleans up and permits a fresh run', async (t) => {
    const started = Promise.withResolvers()
    const stopped = Promise.withResolvers()
    let created = 0
    let disconnected = 0
    let cleaned = false
    const { tests } = fixture(t, () => {
      created++
      if (created > 1) return healthy()
      return {
        async diagnose(connection, trace) {
          await trace('login', () => {
            started.resolve()
            return stopped.promise
          })
          await trace('health', () => {})
          await trace('cleanup', () => {
            cleaned = true
          })
        },
        async disconnect() {
          disconnected++
          stopped.resolve()
        },
      }
    })
    const updates = []
    const run = tests.run({ id: 1, form }, (value) => updates.push(value))
    await started.promise
    await tests.cancel(2)
    assert.equal(disconnected, 0)
    assert.ok((await tests.run({ id: 2, form })).error)
    assert.equal(created, 1)
    const stop = () => (operation === 'close' ? tests.close() : tests.cancel(1))
    await Promise.all([stop(), stop()])
    const result = await run
    assert.equal(result.result, 'cancelled')
    assert.deepEqual(
      result.steps.map((s) => s.state),
      ['cancelled', 'ok'],
    )
    assert.equal(cleaned, true)
    assert.equal(updates.length, 1)
    assert.equal(disconnected, 1)
    assert.equal((await tests.run({ id: 2, form })).result, 'ok')
    assert.equal(created, 2)
    await tests.close()
  })
}
