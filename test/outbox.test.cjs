'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createOutbox, draftOf } = require('../renderer/outbox.mjs')

const id = 'ses_test'
const abort = '/session/' + id + '/abort'
const prompt = '/session/' + id + '/prompt_async'

function setup() {
  const stop = Promise.withResolvers()
  const calls = []
  const prompts = []
  const d = {
    live: true,
    statusReady: true,
    session: [{ id }],
    session_status: { [id]: { type: 'busy' } },
    awaitingStatus: new Map(),
    permission: {},
    question: {},
    models: [],
  }
  const project = {
    d,
    directory: '/work',
    host: { drafts: {}, profile: { port: 4096 } },
    disk: { draft() {} },
    online: true,
    canSend: () => true,
    current: () => id,
    report() {},
    track() {},
    update: () => outbox.check(),
    async api(path, { body }) {
      calls.push(path)
      if (path === abort) return stop.promise
      prompts.push(body)
      if (project.sendError) throw project.sendError
      d.awaitingStatus.delete(id)
      d.session_status[id] = { type: 'busy' }
    },
    async reconcile(history) {
      calls.push(['reconcile', history])
      d.session_status = { [id]: { type: 'idle' } }
    },
  }
  const outbox = createOutbox(project)
  const draft = draftOf(project.host.drafts, project.directory + '\0' + id)
  const submit = (queued) => outbox.submit(id, { interrupt: true, queued })
  return { project, d, draft, outbox, stop, calls, prompts, submit }
}

test('OpenCode sends the captured correction once after abort and a fresh idle snapshot', async () => {
  const { draft, outbox, stop, calls, prompts, submit } = setup()
  draft.text = '下一项'
  await outbox.submit(id, { enqueue: true })
  const file = { type: 'file', mime: 'text/plain', url: 'file:///work/example' }
  Object.assign(draft, { text: '只检查', files: [file], model: 'local/first' })
  const sending = submit()
  const job = draft.interrupting
  assert.equal(draft.stopping, true)
  assert.ok(job)
  assert.equal(job, draft.queue[1])
  assert.equal(draft.text, '')
  Object.assign(draft, { text: '新草稿', model: 'local/next' })
  await submit(job)
  assert.deepEqual(calls, [abort])
  stop.resolve(true)
  await sending
  await submit(job) // A stale click must not abort the new run.
  assert.deepEqual(calls, [abort, ['reconcile', false], prompt])
  assert.deepEqual(prompts[0].parts, [{ type: 'text', text: '只检查' }, file])
  assert.deepEqual(prompts[0].model, { providerID: 'local', modelID: 'first' })
  assert.equal(draft.text, '新草稿')
  assert.equal(draft.interrupting, undefined)
  assert.equal(draft.stopping, false)
  assert.equal(draft.paused, false)
  assert.deepEqual(
    draft.queue.map((job) => job.text),
    ['下一项'],
  )
})

test('OpenCode stop leaves a queued correction available to send once without retyping', async () => {
  const { draft, outbox, stop, prompts, submit } = setup()
  draft.text = '先别修改'
  await outbox.submit(id, { enqueue: true })
  const [job] = draft.queue
  stop.resolve(true)
  await outbox.stop(id)
  assert.equal(draft.paused, true)
  assert.deepEqual(prompts, [])
  await submit(job)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].parts[0].text, '先别修改')
  assert.deepEqual(draft.queue, [])
  assert.equal(draft.paused, false)
})

test('OpenCode preserves queue order on send failure and can retry one paused item while idle', async () => {
  const { project, draft, outbox, stop, calls, prompts, submit } = setup()
  for (const text of ['前', '纠正', '后']) {
    draft.text = text
    await outbox.submit(id, { enqueue: true })
  }
  draft.text = '新草稿'
  const [first, chosen, last] = draft.queue
  project.sendError = Error('连接中断')
  stop.resolve(true)
  await submit(chosen)
  assert.deepEqual(draft.queue, [first, chosen, last])
  assert.equal(draft.paused, true)
  project.sendError = null
  await submit(chosen)
  assert.deepEqual(calls, [abort, ['reconcile', false], prompt, prompt])
  assert.deepEqual(
    prompts.map((body) => body.parts[0].text),
    ['纠正', '纠正'],
  )
  assert.deepEqual(draft.queue, [first, last])
  assert.equal(draft.paused, true)
  assert.equal(draft.text, '新草稿')
})

for (const scenario of [
  'abort refused',
  'abort failed',
  'stale status',
  'settings reload',
  'navigation',
  'new route',
  'offline',
  'permission',
  'question',
  'pause',
]) {
  test('OpenCode keeps the unsent correction paused on ' + scenario, async () => {
    const { project, d, draft, outbox, stop, prompts, submit } = setup()
    draft.text = '只检查'
    const sending = submit()
    if (scenario === 'stale status') {
      d.session_status[id].type = 'idle'
      project.reconcile = async () => {}
    }
    if (scenario === 'navigation') project.current = () => 'other'
    if (scenario === 'new route') project.api = project.api.bind(project)
    if (scenario === 'offline') d.live = false
    if (scenario === 'settings reload') project.canSend = () => false
    if (scenario === 'permission' || scenario === 'question') d[scenario][id] = [{ id: 'request' }]
    if (scenario === 'pause') outbox.pause()
    if (scenario === 'abort failed') stop.reject(Error('停止失败'))
    else stop.resolve(scenario !== 'abort refused')
    await sending
    assert.deepEqual(prompts, [])
    assert.deepEqual(
      draft.queue.map((job) => job.text),
      ['只检查'],
    )
    assert.equal(draft.paused, true)
    assert.equal(draft.stopping, false)
    assert.equal(draft.interrupting, undefined)
  })
}
