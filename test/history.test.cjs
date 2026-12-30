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
    () => {
      const rows = d.message.a?.map((m) => m.id)
      if (rows && JSON.stringify(rows) !== JSON.stringify(updates.at(-1))) updates.push(rows)
    },
    (message) => errors.push(message),
  )
  return { d, read, errors, updates }
}

test('fork waits for the copy before reading, deduplicates clicks and discards partial history', async () => {
  const post = Promise.withResolvers()
  const requests = []
  const { d, read } = await fixture(async (url) => {
    requests.push(url)
    return [row('final')]
  })
  const creating = read.fork('a', () => post.promise)
  await read.fork('a', () => assert.fail('duplicate POST'))
  d.session.push({ id: 'branch' })
  assert.equal(read.forkState('a'), undefined)
  assert.equal(read.forkState('branch'), 'copying')
  await read.load('branch', { prefetch: true })
  await read.load('branch')
  assert.deepEqual(requests, [])

  d.message.branch = [{ id: 'partial' }]
  d.part.partial = []
  d.coverage.set('branch', { complete: true })
  post.resolve({ id: 'branch' })
  await creating
  assert.equal(read.forkState('branch'), 'loading')
  assert.equal(d.coverage.has('branch'), false)
  await read.load('branch')
  assert.equal(requests.length, 1)
  assert.equal(read.forkState('branch'), undefined)
  assert.deepEqual(d.message.branch, [{ id: 'final' }])
  assert.equal(d.part.partial, undefined)
})

test('parallel forks do not hide completed copies or new live sessions', async () => {
  const post = Promise.withResolvers()
  const { read } = await fixture(async () => [])
  const first = read.fork('a', () => post.promise)
  await read.fork('b', async () => ({ id: 'second' }))
  await read.load('second')
  read.liveSession('other')
  assert.equal(read.forkState('second'), undefined)
  assert.equal(read.forkState('other'), undefined)
  assert.equal(read.forkState('first'), 'copying')
  post.reject(Error('copy failed'))
  await assert.rejects(first, /copy failed/)
  assert.equal(read.forkState('first'), undefined)
})

test('failed initial history reads can retry and late fork results after disconnect are ignored', async () => {
  let retry = false
  const { read, errors } = await fixture(async () => {
    if (!retry) throw Error('read failed')
    return []
  })
  await read.fork('a', async () => ({ id: 'branch' }))
  await read.load('branch')
  assert.equal(read.forkState('branch'), 'failed')
  assert.deepEqual(errors, ['read failed'])
  retry = true
  await read.load('branch')
  assert.equal(read.forkState('branch'), undefined)

  const post = Promise.withResolvers()
  const pending = read.fork('a', () => post.promise)
  read.invalidate({ disconnected: true })
  post.resolve({ id: 'late' })
  assert.equal(await pending, undefined)
  assert.equal(read.forkState('late'), undefined)
})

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
  await loading
  assert.equal(requests.length, 1)
  assert.deepEqual(updates, [['2', '3']])
  assert.ok(!d.loaded.a)
  assert.equal(read.load('a'), undefined)
  const more = read.older('a')
  assert.equal(read.older('a'), more)
  d.message.a = [{ id: '2', finish: 'stop' }, { id: '4' }]
  d.part['2'][0] = { id: 'p', text: 'newer' }
  read.event('message.updated', { info: { sessionID: 'a', id: '2' } })
  read.event('message.part.delta', { sessionID: 'a', messageID: '2', partID: 'p' })
  read.event('message.removed', { sessionID: 'a', messageID: '3' })
  read.event('message.updated', { info: { sessionID: 'a', id: '4' } })
  read.event('message.removed', { sessionID: 'b', messageID: '1' })
  older.resolve([row('1')])
  await more
  assert.equal(requests.length, 2)
  assert.match(requests[1], /before=next%2Fpage/)
  assert.deepEqual(updates[1], ['1', '2', '4'])
  assert.equal(d.message.a[1].finish, 'stop')
  assert.equal(d.part['2'][0].text, 'newer')
  assert.equal(d.loaded.a, true)
})

test('switching sessions keeps independent work, disconnect cancels pending pages silently', async () => {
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
  await read.load('a')
  const first = read.older('a')
  await read.load('b')
  assert.ok(!signal.aborted)
  read.invalidate()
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
  await read.load('a', { force: true })
  assert.deepEqual(updates, [['1', '2', '3']])
  assert.deepEqual(
    d.message.a.map((m) => m.id),
    ['1', '2', '3'],
  )
})

test('cursorless servers still expand the limit, repeated cursors stop pagination', async () => {
  const { initialHistorySize } = await import('../renderer/history.mjs')
  const all = Array.from({ length: initialHistorySize + 1 }, (_, i) => row(String(i)))
  const { read, updates } = await fixture(async (url) => {
    const limit = Number(new URL(url, 'http://localhost').searchParams.get('limit'))
    return all.slice(-limit)
  })
  await read.load('a')
  assert.equal(updates.length, 1)
  await read.older('a')
  assert.deepEqual(
    updates.map((rows) => rows.length),
    [initialHistorySize, all.length],
  )
  const repeated = await fixture(async (_, { onCursor }) => {
    onCursor('again')
    return [row('1')]
  })
  await repeated.read.load('a')
  await repeated.read.older('a')
  assert.match(repeated.errors[0], /重复分页游标/)
  assert.ok(!repeated.d.loaded.a)
})

test('1,000 messages take one tail request, A → B → A stays warm and earlier pages are opt-in', async () => {
  const all = Array.from({ length: 1000 }, (_, i) => row(String(i).padStart(4, '0')))
  const requests = []
  const { read, d, errors } = await fixture(async (path, { onCursor }) => {
    const url = new URL(path, 'http://test')
    requests.push(path)
    if (url.pathname.includes('/b/')) return [row('other')]
    const before = Number(url.searchParams.get('before') || all.length)
    const start = Math.max(0, before - Number(url.searchParams.get('limit')))
    if (start) onCursor(String(start))
    return all.slice(start, before)
  })
  await read.load('a')
  assert.equal(d.message.a.length, 75)
  await read.load('b', { prefetch: true })
  await read.load('b')
  await read.load('a')
  assert.equal(requests.length, 2)
  await read.older('a')
  assert.equal(d.message.a.length, 175)
  await read.load('a', { force: true })
  assert.equal(d.message.a.length, 175)
  while (!d.loaded.a && requests.length < 20) await read.older('a')
  assert.equal(d.message.a.length, 1000)
  assert.equal(requests.length, 13)
  assert.deepEqual(errors, [])
  read.invalidate()
  await read.load('a')
  assert.equal(d.message.a.length, 75)
  assert.equal(d.part['0001'], undefined)
})

test('slow older pages cannot resurrect removed messages or parts', async () => {
  const pending = Promise.withResolvers()
  const { read, d } = await fixture(async (url, { onCursor }) => {
    if (url.includes('before=')) return pending.promise
    onCursor('earlier')
    return [row('z')]
  })
  await read.load('a')
  const loading = read.older('a')
  read.event('message.removed', { sessionID: 'a', messageID: 'b' })
  read.event('message.part.removed', { sessionID: 'a', messageID: 'c', partID: 'p' })
  pending.resolve([row('a'), row('b'), row('c')])
  await loading
  assert.deepEqual(
    d.message.a.map((m) => m.id),
    ['a', 'c', 'z'],
  )
  assert.equal(d.part.b, undefined)
  assert.deepEqual(d.part.c, [])
})
