const test = require('node:test')
const assert = require('node:assert/strict')
const { startApproval, scopedSessions, preflight } = require('../modules/auto-approval/runner.cjs')
const { keyOf, claimManual } = require('../renderer/permission-lock.cjs')
const { normalizeRules } = require('../modules/auto-approval/rules.cjs')
const item = {
  id: 'p',
  sessionID: 's',
  permission: 'bash',
  patterns: ['npm test'],
  metadata: { command: 'npm test' },
}
const directory = '/work'
const key = keyOf(directory, item)
function setup(api) {
  const records = []
  const options = {
    item,
    directory,
    api,
    attempts: new Map(),
    rules: normalizeRules({ enabled: true, development: true }),
    record: (r) => records.push(r),
    reconcile() {},
    update() {},
    delay: async () => {},
  }
  return { options, records, start: () => startApproval(options) }
}
test('transient errors retry only after another pending check', async () => {
  let reads = 0,
    writes = 0
  const { start, records } = setup(async (path, options) => {
    if (path === '/permission') {
      if (++reads === 1) throw Error('transient')
      return [item]
    }
    assert.deepEqual(options.body, { reply: 'once' })
    if (++writes === 1) throw Error('response lost')
    return true
  })
  const job = start()
  assert.equal(start(), undefined)
  await job.promise
  assert.deepEqual([reads, writes, records.length], [3, 2, 1])
  assert.equal(start(), undefined)
})
test('no repeated reply after lost response when request disappeared or changed', async () => {
  for (const next of [
    [],
    [{ ...item, metadata: { command: 'npm run build' }, patterns: ['npm run build'] }],
    [{ ...item, metadata: { command: 'git reset --hard' } }],
  ]) {
    let writes = 0
    const { start } = setup(async (path) => {
      if (path === '/permission') return writes ? next : [item]
      writes++
      throw Error('response lost')
    })
    await start().promise
    assert.equal(writes, 1)
  }
})
test('preflight ignores object key order in event and pending JSON', async () => {
  let writes = 0
  const pending = {
    ...item,
    metadata: { details: [{ b: 2, a: 1 }], ...item.metadata },
    tool: { callID: 'c', messageID: 'm' },
  }
  const { options, records, start } = setup(async (path) => {
    if (path === '/permission') return [pending]
    writes++
    return true
  })
  options.item = {
    ...item,
    metadata: { ...item.metadata, details: [{ a: 1, b: 2 }] },
    tool: { messageID: 'm', callID: 'c' },
  }
  await start().promise
  assert.equal(writes, 1)
  assert.equal(records[0].state, '已自动批准')
})
test('preflight records changed values or array order and leaves the request for manual review', async () => {
  const original = {
    ...item,
    metadata: { ...item.metadata, args: ['one', 'two'] },
    tool: { messageID: 'm', callID: 'c' },
  }
  for (const changed of [
    { metadata: { ...item.metadata, args: ['two', 'one'] } },
    { metadata: { ...item.metadata, args: { 0: 'one', 1: 'two' } } },
    { metadata: item.metadata },
    { tool: { ...original.tool, callID: 'other' } },
    { patterns: [] },
  ]) {
    let writes = 0
    const { options, records, start } = setup(async (path) => {
      if (path === '/permission') return [{ ...original, ...changed }]
      writes++
      return true
    })
    options.item = original
    await start().promise
    assert.equal(writes, 0)
    assert.deepEqual(
      records.map((r) => r.state),
      ['请求已变化，需手动确认'],
    )
    assert.equal(start(), undefined)
    assert.ok(claimManual(options.attempts, key))
  }
})
test('manual reply takes precedence during preflight, in-flight posts are exclusive', async () => {
  const gate = Promise.withResolvers()
  let writes = 0
  const { start, options } = setup(async (path) => {
    if (path === '/permission') return gate.promise
    writes++
    assert.equal(claimManual(options.attempts, key), false)
    return true
  })
  const job = start()
  assert.ok(claimManual(options.attempts, key))
  gate.resolve([item])
  await job.promise
  assert.equal(writes, 0)
  options.attempts.clear()
  await start().promise
  assert.equal(writes, 1)
})
test('cancellation releases a check and permanent refusal does not loop', async () => {
  let writes = 0
  const { start, options } = setup(async (path) => {
    if (path === '/permission') return [item]
    writes++
    throw Object.assign(Error('denied'), { status: 403 })
  })
  const stale = start()
  stale.cancel()
  const current = start()
  await Promise.all([stale.promise, current.promise])
  assert.equal(writes, 1)
  assert.equal(start(), undefined)
  assert.ok(claimManual(options.attempts, key))
})
test('scope includes descendants, never unrelated projects, archived or missing sessions', () => {
  const rows = [
    { id: 'root' },
    { id: 'sub', parentID: 'root' },
    { id: 'other' },
    { id: 'nested', parentID: 'sub' },
    { id: 'archived', time: { archived: 1 } },
    { id: 'elsewhere', parentID: 'root', directory: '/other' },
  ].map((s) => ({ directory, ...s }))
  assert.deepEqual([...scopedSessions(rows, directory, 'root')], ['root', 'sub', 'nested'])
  assert.deepEqual([...scopedSessions(rows, directory, '*')], ['root', 'sub', 'other', 'nested'])
  assert.equal(scopedSessions(rows, directory, 'missing').size, 0)
})
test('project scope ignores only trailing slashes, not sibling or nested paths', () => {
  const rows = [
    { id: 'root', directory: '/work/' },
    { id: 'child', directory: '/work', parentID: 'root' },
    { id: 'sibling', directory: '/work2/' },
    { id: 'nested', directory: '/work/src/' },
    { id: 'traversal', directory: '/work/src/..' },
    { id: 'missing' },
  ]
  assert.deepEqual([...scopedSessions(rows, '/work', 'root')], ['root', 'child'])
  assert.deepEqual([...scopedSessions(rows, '/work//', '*')], ['root', 'child'])
  assert.equal(scopedSessions(rows, '', '*').size, 0)
})
test('large batches proceed independently of manual or failed requests', async () => {
  const pending = Array.from({ length: 120 }, (_, n) => ({ ...item, id: 'p' + n }))
  pending[0].permission = 'doom_loop'
  let replies = 0,
    reads = 0
  const { options } = setup(async (path, request) => {
    if (path === '/permission') {
      reads++
      return pending
    }
    if (path === '/permission/p1/reply') return false
    assert.equal(request.body.reply, 'once')
    replies++
    return true
  })
  options.initialCheck = preflight(options.api)
  await Promise.all(pending.map((item) => startApproval({ ...options, item })?.promise))
  assert.equal(reads, 1)
  assert.equal(replies, 118)
})

const tool = { messageID: 'm', callID: 'c' }
const part = {
  ...tool,
  sessionID: item.sessionID,
  type: 'tool',
  tool: 'bash',
  state: { status: 'running', input: { command: 'npm test', workdir: '/work' } },
}
function messageSetup(read) {
  const pending = { ...item, metadata: {}, tool }
  const replies = []
  const fixture = setup(async (path, request) => {
    if (path === '/permission') return [pending]
    if (path === '/session/s/message/m')
      return { info: { id: 'm', sessionID: 's', role: 'assistant' }, parts: read(request.signal) }
    replies.push([path, request.body])
    return true
  })
  fixture.options.item = pending
  return { ...fixture, replies }
}
test('uncached shell requests recover the running command from its message', async () => {
  let reads = 0
  const { start, replies, records } = messageSetup(() => {
    reads++
    return [part]
  })
  await start().promise
  assert.equal(reads, 1)
  assert.deepEqual(replies, [['/permission/p/reply', { reply: 'once' }]])
  assert.equal(records[0].rule, 'npm test')
})
test('a late tool input can still match after checking the pending request again', async () => {
  let reads = 0
  const { start, replies, records } = messageSetup(() => (++reads === 1 ? [] : [part]))
  await start().promise
  assert.equal(reads, 2)
  assert.equal(replies.length, 1)
  assert.deepEqual(
    records.map((r) => r.state),
    ['已自动批准'],
  )
})
test('matching patterns cannot override an outside workdir or an unverified tool call', async () => {
  for (const parts of [
    [{ ...part, state: { ...part.state, input: { command: 'npm test', workdir: '/work2' } } }],
    [{ ...part, tool: 'read' }],
    [{ ...part, callID: 'other' }],
    [{ ...part, messageID: 'other' }],
    [{ ...part, sessionID: 'other' }],
    [{ ...part, state: { ...part.state, status: 'completed' } }],
    [part, part],
  ]) {
    const { start, replies } = messageSetup(() => parts)
    await start().promise
    assert.deepEqual(replies, [])
  }
})
test('a fresh message must still agree with the cached command and workdir', async () => {
  for (const change of [{ command: 'npm run build' }, { workdir: '/work/src' }]) {
    const { start, options, replies, records } = messageSetup(() => [
      { ...part, state: { ...part.state, input: { ...part.state.input, ...change } } },
    ])
    options.item.patterns = []
    options.parts = [part]
    await start().promise
    assert.deepEqual(replies, [])
    assert.equal(records[0].state, '无法确认命令原文')
  }
})
test('cancellation or manual takeover during the message read prevents automatic reply', async () => {
  for (const manual of [false, true]) {
    let aborted
    const { start, options, replies, records } = messageSetup((signal) => {
      if (manual) claimManual(options.attempts, key)
      else job.cancel()
      aborted = signal.aborted
      return [part]
    })
    options.parts = [part]
    const job = start()
    await job.promise
    assert.equal(aborted, true)
    assert.equal(options.attempts.has(key), manual)
    assert.deepEqual(replies, [])
    assert.deepEqual(records, [])
  }
})
