'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { cursor } = require('../desktop/engines.cjs')
const { createCliSessions } = require('../renderer/cli-sessions.mjs')
const { draftOf } = require('../renderer/outbox.mjs')

const native = {
  models: [
    { key: 'sonnet', name: 'Sonnet', current: true },
    { key: 'auto', name: 'Auto' },
  ],
}

function setup(...catalogs) {
  const drafts = {}
  const desktop = { agent: async () => catalogs.shift() }
  const project = {
    host: { desk: { desktop }, drafts },
    disk: { draft() {} },
    directory: '/work',
    online: true,
    api: { route: 'first' },
    changed() {},
  }
  const cli = createCliSessions(project)
  const draft = (id = cursor.draft) => draftOf(drafts, project.directory + '\0' + id)
  return { cli, project, draft }
}

test('Cursor seeds fresh drafts from the native auto ID, including a cached catalog', async () => {
  const { cli, draft } = setup(native)
  for (const model of ['', 'custom[effort=high]']) {
    const id = cursor.prefix + crypto.randomUUID()
    cli.restore({ sessionID: id, model, mode: 'plan' })
    await cli.loadModels(id)
    assert.equal(draft(id).model, model)
  }
  const fresh = draft()
  await cli.loadModels(cursor.draft)
  assert.equal(fresh.model, 'auto')
})

test('Cursor preserves explicit CLI default and manual IDs across discovery and refresh', async () => {
  for (const model of ['', 'manual[effort=high]']) {
    const { cli, draft } = setup(native, native)
    const fresh = draft()
    const pending = cli.loadModels(cursor.draft)
    Object.assign(fresh, { model, modelChosen: true })
    await pending
    assert.equal(fresh.model, model)
    await cli.loadModels(cursor.draft, true)
    assert.equal(fresh.model, model)
  }
})

test('Cursor falls back when auto is absent, discovery fails or --model is unsupported', async () => {
  for (const result of [{ models: [{ key: 'other', name: 'Auto' }] }, null, { model: false }]) {
    const { cli, draft } = setup(native, result)
    const fresh = draft()
    await cli.loadModels(cursor.draft)
    assert.equal(fresh.model, 'auto')
    await cli.loadModels(cursor.draft, true)
    assert.equal(fresh.model, '')
  }
})

test('A delayed Cursor catalog from another connection cannot set the new default', async () => {
  const pending = Promise.withResolvers()
  const { cli, project, draft } = setup(pending.promise, { models: [{ key: 'other' }] })
  const fresh = draft()
  const old = cli.loadModels(cursor.draft)
  project.api.route = 'second'
  await cli.loadModels(cursor.draft)
  pending.resolve(native)
  await old
  assert.equal(fresh.model, '')
})

const tick = () => new Promise((resolve) => setImmediate(resolve))

function runningChat(t, ready = true) {
  global.requestAnimationFrame = setImmediate
  global.cancelAnimationFrame = clearImmediate
  t.after(() => {
    delete global.requestAnimationFrame
    delete global.cancelAnimationFrame
  })
  const { cli, project, draft } = setup()
  const id = cursor.prefix + crypto.randomUUID()
  const pending = []
  const stop = Promise.withResolvers()
  const stops = []
  const { desk } = project.host
  Object.assign(project, {
    current: () => id,
    d: { revision: 0 },
    report() {},
  })
  Object.assign(desk, { touch() {}, changed() {} })
  desk.desktop.agent = (request, receive) => {
    if (request.action === 'stop') {
      stops.push(request)
      return stop.promise
    }
    const { promise, resolve } = Promise.withResolvers()
    pending.push({ request, receive, resolve })
    return promise
  }
  cli.restore({ sessionID: id })
  cli.d.coverage.set(id, { complete: true })
  const input = draft(id)
  const submit = (text, options) => {
    if (text != null) input.text = text
    return cli.submit(id, options)
  }
  const first = submit('原始请求')
  if (ready) pending[0].receive({ type: 'ready' })
  const prompts = () =>
    cli.d.message[id].filter((m) => m.role === 'user').map((m) => cli.d.part[m.id][0].text)
  return { cli, id, input, project, submit, prompts, first, pending, stop, stops }
}

test('Cursor sends a correction exactly once after the interrupted run drains', async (t) => {
  const { id, input, submit, prompts, pending, stop, stops } = runningChat(t)
  await submit('下一项')
  input.model = 'sonnet'
  const correction = submit('/ask 只读检查', { interrupt: true })
  const job = input.interrupting
  assert.equal(input.stopping, true)
  assert.equal(job, input.queue[1])
  assert.equal(input.text, '')
  input.text = '另一份草稿'
  input.model = 'auto'
  await submit(null, { interrupt: true, queued: job })
  assert.equal(stops.length, 1)
  assert.equal(stops[0].runID, pending[0].request.runID)
  stop.resolve()
  await tick()
  assert.deepEqual(prompts(), ['原始请求'])
  pending[0].resolve({ stopped: true })
  await tick()
  assert.equal(input.stopping, false)
  assert.equal(input.interrupting, undefined)
  const second = pending[1]
  assert.equal(second.request.sessionID, id)
  assert.equal(second.request.fresh, false)
  assert.equal(second.request.mode, 'ask')
  assert.equal(second.request.model, 'sonnet')
  assert.deepEqual(prompts(), ['原始请求', '只读检查'])
  second.receive({ type: 'ready' })
  await submit(null, { interrupt: true, queued: job })
  assert.equal(stops.length, 1)
  second.resolve({ text: '完成' })
  await correction
  assert.deepEqual(prompts(), ['原始请求', '只读检查', '下一项'])
  assert.equal(input.text, '另一份草稿')
  pending[2].receive({ type: 'ready' })
  pending[2].resolve({ text: '结束' })
  await tick()
})

test('a selected Cursor job waits for stop confirmation and respects a paused queue', async (t) => {
  const { input, submit, first, pending, stop, prompts } = runningChat(t)
  for (const text of ['前', '纠正', '后']) await submit(text)
  input.paused = true
  input.text = '草稿'
  const chosen = input.queue[1]
  const correction = submit(null, { interrupt: true, queued: chosen })
  pending[0].resolve({ text: '刚好完成' })
  await first
  assert.equal(pending.length, 1)
  assert.equal(input.stopping, true)
  stop.resolve()
  await tick()
  assert.equal(pending[1].request.text, '纠正')
  pending[1].resolve({ error: '启动失败' })
  await correction
  assert.deepEqual(prompts(), ['原始请求'])
  assert.deepEqual(
    input.queue.map((q) => q.text),
    ['前', '纠正', '后'],
  )
  const retry = submit(null, { interrupt: true, queued: chosen })
  pending[2].receive({ type: 'ready' })
  pending[2].resolve({ text: '已纠正' })
  await retry
  assert.deepEqual(prompts(), ['原始请求', '纠正'])
  assert.deepEqual(
    input.queue.map((q) => q.text),
    ['前', '后'],
  )
  assert.equal(input.paused, true)
  assert.equal(input.text, '草稿')
})

for (const scenario of ['stop error', 'failure', 'navigation', 'new route', 'disconnect']) {
  test('Cursor keeps the unsent correction paused on ' + scenario, async (t) => {
    const { cli, input, project, submit, pending, stop, prompts, first } = runningChat(t)
    const correction = submit('只查看', { interrupt: true })
    stop.resolve(scenario === 'stop error' ? { error: '停止失败' } : undefined)
    await tick()
    if (scenario === 'navigation') project.current = () => 'other'
    if (scenario === 'new route') project.api.route = 'new'
    if (scenario === 'disconnect') cli.disconnect()
    pending[0].resolve(scenario === 'failure' ? { error: '失败' } : { stopped: true })
    await Promise.all([first, correction])
    assert.equal(input.stopping, false)
    assert.equal(input.interrupting, undefined)
    assert.equal(input.paused, true)
    assert.deepEqual(
      input.queue.map((q) => q.text),
      ['只查看'],
    )
    assert.deepEqual(prompts(), ['原始请求'])
  })
}

test('Cursor ignores interruption before ready, without losing the original or newer draft', async (t) => {
  const { input, submit, first, pending, stops, prompts } = runningChat(t, false)
  await submit('新的输入', { interrupt: true })
  assert.equal(stops.length, 0)
  assert.equal(input.text, '新的输入')
  pending[0].resolve({ error: '初始化失败' })
  await first
  assert.equal(input.text, '原始请求\n\n新的输入')
  assert.deepEqual(prompts(), [])
})

test('a plain Cursor stop pauses pending prompts even if the turn finished first', async (t) => {
  const { cli, id, input, submit, first, pending, stop, prompts } = runningChat(t)
  await submit('稍后继续', { enqueue: true })
  const request = cli.stop(id)
  assert.equal(input.paused, true)
  assert.equal(input.interrupting, undefined)
  pending[0].resolve({ text: '刚好完成' })
  await first
  stop.resolve()
  await request
  assert.deepEqual(prompts(), ['原始请求'])
  assert.equal(input.paused, true)
  assert.equal(input.stopping, false)
  const resume = submit(null, { resumeQueue: true })
  pending[1].receive({ type: 'ready' })
  pending[1].resolve({ text: '完成' })
  await resume
  assert.deepEqual(prompts(), ['原始请求', '稍后继续'])
})

test('a removed Cursor correction never sends or promotes a different queue item', async (t) => {
  const { input, submit, first, pending, stop, prompts } = runningChat(t)
  await submit('保留')
  const correction = submit('取消', { interrupt: true })
  pending[0].resolve({ stopped: true })
  await first
  input.queue = input.queue.filter((item) => item !== input.interrupting)
  stop.resolve()
  await correction
  assert.deepEqual(prompts(), ['原始请求'])
  assert.equal(input.paused, true)
  assert.equal(input.stopping, false)
  assert.equal(input.queue[0].text, '保留')
})
