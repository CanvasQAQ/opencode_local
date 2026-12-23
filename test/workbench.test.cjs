'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { routeEvent, hostEvents } = require('../renderer/host-events.mjs')
const { beginSnapshot } = require('../renderer/snapshot.mjs')

function projects() {
  return new Map(
    ['/a', '/b'].map((directory) => [
      directory,
      {
        directory,
        online: true,
        d: { session: [{ id: 'same' }, { id: directory }] },
        received: [],
        recoveries: 0,
        event(e) {
          this.received.push(e)
        },
        live(value) {
          this.connected = value
        },
        recoverSoon() {
          this.recoveries++
        },
      },
    ]),
  )
}

test('global events match the directory, ambiguous events cannot target an arbitrary session', () => {
  const list = projects()
  const a = list.get('/a'),
    b = list.get('/b')
  const payload = {
    type: 'session.status',
    properties: { sessionID: 'same', status: { type: 'busy' } },
  }
  routeEvent(list, { directory: '/a/', payload })
  routeEvent(list, { directory: '/unknown', payload })
  routeEvent(list, {
    directory: '/a',
    payload: { type: 'session.created', properties: { info: { directory: '/b' } } },
  })
  routeEvent(list, payload)
  assert.deepEqual(a.received, [payload])
  assert.deepEqual(b.received, [])
  assert.equal(b.recoveries, 1)
  routeEvent(list, { type: 'session.idle', properties: { sessionID: '/b' } })
  assert.equal(b.received.length, 1)
  routeEvent(list, { type: 'global.disposed' })
  assert.equal(a.received.length, 2)
  assert.equal(b.received.length, 2)
})

test('old servers use a scoped stream per open directory and ignore stale subscription IDs', (t) => {
  const calls = []
  const list = projects()
  const feed = hostEvents(
    {
      projects: list,
      id: 'host',
      desk: {
        desktop: {
          watch: async (req) => {
            calls.push(req)
          },
        },
      },
    },
    'route',
  )
  t.after(() => feed.close())
  assert.equal(calls.length, 1)
  assert.equal(calls[0].directory, '')
  feed.receive({ ...calls[0], kind: 'unsupported' })
  assert.deepEqual(
    calls.map((c) => c.directory),
    ['', '/a', '/b'],
  )
  feed.receive({ ...calls[1], kind: 'open' })
  const data = {
    kind: 'data',
    raw: JSON.stringify({ type: 'permission.asked', properties: { sessionID: 'same' } }),
  }
  feed.receive({ ...calls[0], ...data })
  feed.receive({ ...calls[1], ...data })
  assert.equal(feed.live('/a'), true)
  assert.equal(feed.live('/b'), false)
  assert.equal(list.get('/a').received.length, 1)
  assert.equal(list.get('/b').received.length, 0)
  feed.remove('/a')
  feed.receive({ ...calls[1], ...data })
  assert.equal(list.get('/a').received.length, 1)
  feed.close()
  assert.equal(calls.length, 5)
  assert.ok(calls.every((c) => c.route === 'route' && c.id === 'host'))
})

test('status snapshots keep live requests and deletions while updating unrelated sessions', () => {
  const batch = beginSnapshot()
  const d = {
    session: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    session_status: { a: { type: 'busy' } },
    question: { a: [{ id: 'live', sessionID: 'a' }] },
    permission: { a: [] },
  }
  batch.record('permission.replied', 'a', { requestID: 'gone' })
  batch.record('session.status', 'a', {})
  batch.record('question.asked', 'a', { id: 'live' })
  batch.merge(d, {
    session_status: { a: { type: 'idle' }, b: { type: 'retry' } },
    permission: [
      { id: 'gone', sessionID: 'a' },
      { id: 'still', sessionID: 'a' },
      { id: 'p', sessionID: 'b' },
      { id: 'foreign', sessionID: 'other' },
    ],
    question: [{ id: 'other', sessionID: 'b' }],
  })
  assert.equal(d.session_status.a.type, 'busy')
  assert.equal(d.session_status.b.type, 'retry')
  assert.equal(d.session_status.c.type, 'idle')
  assert.deepEqual(
    d.permission.a.map((r) => r.id),
    ['still'],
  )
  assert.equal(d.permission.b[0].id, 'p')
  assert.equal(d.permission.other, undefined)
  assert.equal(d.question.a[0].id, 'live')
  assert.equal(d.question.b[0].id, 'other')
})
