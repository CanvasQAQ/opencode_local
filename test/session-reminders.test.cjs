const assert = require('node:assert/strict')
const test = require('node:test')
const { sessionReminders } = require('../renderer/session-reminders.mjs')

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const d = {
    session: [{ id: 'a' }, { id: 'b', parentID: 'a' }],
    session_status: {},
    permission: {},
    question: {},
    awaitingStatus: new Map(),
    live: true,
    current: 'a',
  }
  const log = []
  const desktop = {
    remind(token, kind, other) {
      this.last = { token, kind, other }
      log.push(kind || 'closed')
    },
    onReminder(run) {
      this.activate = run
      return () => {}
    },
  }
  const host = {
    d,
    directory: '/demo',
    attempts: new Map(),
    api: t.mock.fn(async () => []),
    update() {},
    reconcile() {},
    report() {},
  }
  const reminders = sessionReminders(d, {
    current: () => d.current,
    draft: () => null,
    approval: (item) => item,
    open: (id) => log.push(id),
    desktop,
    host,
  })
  function emit(type, sessionID = 'a') {
    reminders.event({ type, properties: { sessionID } })
  }
  function status(type, id = 'a') {
    d.session_status[id] = { type }
    emit('session.status', id)
  }
  return { d, reminders, log, emit, status, desktop, host, wait: () => t.mock.timers.tick(1000) }
}

test('only another session bypasses focus suppression and visiting it withdraws the notification', async (t) => {
  const { d, desktop, reminders, emit, log, wait } = fixture(t)
  d.permission.a = [{ id: '1', sessionID: 'a', permission: 'read' }]
  emit('permission.asked')
  wait()
  assert.equal(desktop.last.other, false)
  d.permission.b = [{ id: '2', sessionID: 'b', permission: 'read' }]
  emit('permission.asked', 'b')
  wait()
  const { token, other } = desktop.last
  assert.equal(other, true)
  reminders.seen('b')
  await desktop.activate(token, 'once')
  reminders.snapshot()
  wait()
  assert.deepEqual(log, ['permission', 'permission', 'closed'])
})

test('a stale or changed permission cannot be approved by an old notification', async (t) => {
  const { d, host, desktop, emit, wait } = fixture(t)
  const item = { id: '1', sessionID: 'a', permission: 'read', patterns: ['first'] }
  d.permission.a = [item]
  emit('permission.asked')
  wait()
  const { token } = desktop.last
  host.api.mock.mockImplementation(async () => [{ ...item, patterns: ['other'] }])
  await desktop.activate(token, 'once')
  await desktop.activate(token, 'reject')
  assert.equal(desktop.last.kind, 'review')
  assert.deepEqual(
    host.api.mock.calls.map((c) => c.arguments[0]),
    ['/permission'],
  )
})

test('a notification action in flight cannot send a reply after leaving the project', async (t) => {
  const { d, host, desktop, reminders, emit, wait } = fixture(t)
  d.permission.a = [{ id: '1', sessionID: 'a', permission: 'read' }]
  emit('permission.asked')
  wait()
  host.api.mock.mockImplementation(async () => d.permission.a)
  const result = desktop.activate(desktop.last.token, 'once')
  reminders.dispose()
  await result
  assert.equal(host.api.mock.callCount(), 1)
})

test('only a running turn can finish, even across duplicate events and refreshes', (t) => {
  const { reminders, log, emit, status, wait } = fixture(t)
  status('idle')
  emit('session.idle')
  wait()
  assert.deepEqual(log, [])
  status('busy')
  status('retry')
  status('idle')
  emit('session.idle')
  reminders.snapshot()
  wait()
  reminders.snapshot()
  wait()
  assert.deepEqual(log, ['finished'])
})

test('stop, failure, queued follow-up and background child idle do not announce completion', (t) => {
  const { reminders, log, emit, status, wait } = fixture(t)
  status('busy')
  reminders.stop('a')
  status('idle')
  wait()
  status('busy')
  status('idle')
  emit('session.error')
  wait()
  status('busy', 'b')
  status('idle', 'b')
  wait()
  status('busy')
  status('idle')
  status('busy')
  wait()
  assert.deepEqual(log, [])
  status('idle')
  reminders.dispose()
  wait()
  assert.deepEqual(log, [])
})

test('pending requests deduplicate, skip quick approvals and clear on resolution', (t) => {
  const { d, reminders, log, emit, wait } = fixture(t)
  d.permission.a = [{ id: 'auto' }]
  emit('permission.asked')
  d.permission.a = []
  emit('permission.replied')
  wait()
  d.permission.a = [{ id: 'handled', done: true }]
  reminders.snapshot()
  wait()
  assert.deepEqual(log, [])
  d.permission.a = []
  emit('permission.replied')
  d.permission.b = [{ id: 'manual', posting: true }]
  emit('permission.asked', 'b')
  wait()
  assert.deepEqual(log, [])
  d.permission.b[0].posting = false
  emit('permission.asked', 'b')
  reminders.snapshot()
  wait()
  assert.deepEqual(log, ['permission'])
  d.permission.b = []
  emit('permission.replied', 'b')
  d.question.a = [{ id: 'one', questions: [{ options: [] }] }]
  emit('question.asked')
  wait()
  d.question.a = [{ id: 'two', questions: [{ options: [{ label: '中文' }] }] }]
  reminders.snapshot()
  wait()
  d.question.a = []
  emit('question.rejected')
  assert.deepEqual(log, ['permission', 'closed', 'question', 'closed', 'decision', 'closed'])
})

test('a permission initially suppressed while focused is announced once when switching projects', (t) => {
  const { d, emit, wait, log, desktop, reminders } = fixture(t)
  d.permission.a = [{ id: 'test', sessionID: 'a', permission: 'read' }]
  emit('permission.asked')
  wait()
  assert.equal(desktop.last.other, false)
  d.current = null
  reminders.leave('a')
  wait()
  assert.equal(desktop.last.other, true)
  reminders.seen('a')
  reminders.leave('a')
  wait()
  assert.deepEqual(log, ['permission', 'closed', 'permission', 'closed'])
})
test('idle after a tunnel interruption prompts review without claiming success', (t) => {
  const { d, reminders, wait, log } = fixture(t)
  d.current = null
  d.interrupted = new Set(['a'])
  d.session_status.a = { type: 'idle' }
  reminders.snapshot()
  wait()
  d.interrupted.clear()
  reminders.snapshot()
  wait()
  assert.deepEqual(log, ['updated'])
})

test('local CLI completions survive an unrelated snapshot, route clicks and cancel on next turn', (t) => {
  const { reminders, log, desktop, wait } = fixture(t)
  reminders.completeLocal('cli-one')
  reminders.snapshot()
  wait()
  assert.deepEqual(log, ['finished'])
  assert.equal(desktop.last.other, true)
  desktop.activate(desktop.last.token)
  assert.deepEqual(log, ['finished', 'closed', 'cli-one'])
  reminders.completeLocal('cli-one')
  reminders.stop('cli-one')
  wait()
  assert.deepEqual(log, ['finished', 'closed', 'cli-one'])
  reminders.completeLocal('cli-two')
  reminders.dispose()
  wait()
  assert.deepEqual(log, ['finished', 'closed', 'cli-one'])
})
