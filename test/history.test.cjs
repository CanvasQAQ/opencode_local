'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const row = (id) => ({ info: { id }, parts: [{ id: 'p', text: 'snapshot' }] })
async function fixture(api) {
  const { createHistory, byId } = await import('../renderer/history.mjs')
  const d = { session: [{ id: 'a' }, { id: 'b' }], message: {}, part: {}, loaded: {} }
  const errors = []
  const updates = []
  const read = createHistory(
    api,
    d,
    (rows) => rows.sort(byId),
    () => updates.push(d.message.a?.map((m) => m.id)),
    (message) => errors.push(message),
  )
  return { d, read, errors, updates }
}

test('one request per history page, with live edits, deletions and additions preserved', async () => {
  const older = Promise.withResolvers()
  const requests = []
  const { d, read, updates } = await fixture(async (url, { onCursor }) => {
    requests.push(url)
    if (requests.length === 1) {
      onCursor('next/page')
      return [row('2'), row('3')]
    }
    return older.promise
  })
  const loading = read.load('a')
  assert.equal(read.load('a'), loading)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(updates, [['2', '3']])
  assert.ok(!d.loaded.a)
  assert.equal(read.load('a'), loading)
  d.message.a = [{ id: '2', finish: 'stop' }, { id: '4' }]
  d.part['2'][0] = { id: 'p', text: 'newer' }
  read.event('message.updated', { info: { sessionID: 'a', id: '2' } })
  read.event('message.part.delta', { sessionID: 'a', messageID: '2', partID: 'p' })
  read.event('message.removed', { sessionID: 'a', messageID: '3' })
  read.event('message.updated', { info: { sessionID: 'a', id: '4' } })
  read.event('message.removed', { sessionID: 'b', messageID: '1' })
  older.resolve([row('1')])
  await loading
  assert.equal(requests.length, 2)
  assert.match(requests[1], /before=next%2Fpage/)
  assert.deepEqual(updates[1], ['1', '2', '4'])
  assert.equal(d.message.a[1].finish, 'stop')
  assert.equal(d.part['2'][0].text, 'newer')
  assert.equal(d.loaded.a, true)
})

test('switching sessions cancels old pages without reporting a connection error', async () => {
  let signal
  const { d, read, errors } = await fixture(async (url, options) => {
    if (url.includes('/b/')) return [row('b')]
    if (!url.includes('before=')) {
      options.onCursor('next')
      return [row('a')]
    }
    signal = options.signal
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(Error('closed'))),
    )
  })
  const first = read.load('a')
  await new Promise((resolve) => setImmediate(resolve))
  await read.load('b')
  await first
  assert.ok(signal.aborted)
  assert.deepEqual(errors, [])
  assert.equal(d.loaded.b, true)
  assert.ok(!d.loaded.a)
})

test('partial history cannot expose reverted messages or truncate cached rows', async () => {
  const { d, read, updates } = await fixture(async (url, { onCursor }) => {
    if (url.includes('before=')) return [row('1'), row('2')]
    onCursor('older')
    return [row('3')]
  })
  d.session[0].revert = { messageID: '2' }
  await read.load('a')
  delete d.session[0].revert
  await read.load('a')
  assert.deepEqual(updates, [
    ['1', '2', '3'],
    ['1', '2', '3'],
  ])
})

test('cursorless servers still expand the limit, repeated cursors stop pagination', async () => {
  const { initialHistorySize } = await import('../renderer/history.mjs')
  const all = Array.from({ length: initialHistorySize + 1 }, (_, i) => row(String(i)))
  const { read, updates } = await fixture(async (url) => {
    const limit = Number(new URL(url, 'http://localhost').searchParams.get('limit'))
    return all.slice(-limit)
  })
  await read.load('a')
  assert.deepEqual(
    updates.map((rows) => rows.length),
    [initialHistorySize, all.length],
  )
  const repeated = await fixture(async (_, { onCursor }) => {
    onCursor('again')
    return [row('1')]
  })
  await repeated.read.load('a')
  assert.match(repeated.errors[0], /重复分页游标/)
  assert.ok(!repeated.d.loaded.a)
})
