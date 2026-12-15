const test = require('node:test')
const assert = require('node:assert/strict')
const { startApproval, keyOf, claimManual } = require('../renderer/approval-runner.cjs')
const { normalizeRules } = require('../desktop/approval-rules.cjs')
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
    rules: normalizeRules({ enabled: true }),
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
