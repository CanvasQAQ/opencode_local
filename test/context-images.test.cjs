'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { server } = require('../modules/context-images/manifest.json')

const filename = path.join(__dirname, '../modules/context-images', server.entry)
const source = fs.readFileSync(filename, 'utf8')
const activate = vm.runInNewContext(source + '\nactivateServer', {}, { filename })
const model = { providerID: 'gateway', modelID: 'vendor/vision' }
const other = { ...model, providerID: 'unlimited' }
const image = (id) => ({
  type: 'file',
  id,
  sessionID: 'session',
  messageID: 'message',
  mime: 'image/png',
  url: 'data:image/png;base64,' + id,
})
const pdf = { ...image('doc'), mime: 'application/pdf' }
const text = { type: 'text', text: '继续' }
const user = (parts, selected = model) => ({ info: { role: 'user', model: selected }, parts })
const assistant = (...parts) => ({ info: { role: 'assistant' }, parts })
const tool = (attachments, state) => ({
  type: 'tool',
  callID: 'call',
  tool: 'read',
  state: {
    status: 'completed',
    input: { filePath: 'file' },
    output: 'read',
    attachments,
    ...state,
  },
})

async function hooks(limit) {
  const plugin = await activate({}, { [server.imageLimitKey]: { 'gateway/vendor/vision': limit } })
  return {
    submit: plugin['chat.message'],
    transform: async (history, request = {}) => {
      // OpenCode consumes the same array it passed to the hook.
      const messages = history.slice()
      await plugin['experimental.chat.messages.transform'](request, { messages })
      return messages
    },
  }
}

test('only a new oversized user submission is rejected before saving', async () => {
  const { submit } = await hooks(1)
  const parts = [text, image('one'), pdf, { ...image('two'), mime: 'image/webp' }]
  const original = structuredClone(parts)
  await assert.rejects(submit({}, { message: { model }, parts }), /2 张.*1 张.*分批/)
  await assert.rejects(submit({ model }, { parts }), /分批/)
  await submit({}, { message: { model: other }, parts })
  await submit({}, { message: { model }, parts: parts.slice(0, 3) })
  await submit(
    {},
    { message: { model }, parts: [image('a'), { ...image('expanded'), synthetic: true }] },
  )
  assert.deepEqual(parts, original)
})

test('a text follow-up recovers an oversized history without changing the saved messages', async () => {
  const { transform } = await hooks(1)
  const history = [
    user([image('one')]),
    user([text, image('two'), pdf, image('three')]),
    user([text]),
  ]
  const original = structuredClone(history)
  const messages = await transform(history)
  const placeholder = messages[0].parts[0]
  assert.equal(placeholder.type, 'text')
  assert.match(placeholder.text, /省略/)
  assert.equal(placeholder.id, 'one')
  assert.equal(placeholder.sessionID, 'session')
  assert.equal(placeholder.messageID, 'message')
  assert.equal(placeholder.url, undefined)
  assert.equal(messages[1].parts[0], text)
  assert.equal(messages[1].parts[1].type, 'text')
  assert.equal(messages[1].parts[2], pdf)
  assert.equal(messages[1].parts[3], history[1].parts[3])
  assert.equal(messages[2], history[2])
  assert.deepEqual(history, original)
  assert.deepEqual(await transform(messages), messages)
})

test('each tool step keeps the newest images in order and preserves tool calls and non-images', async () => {
  const { transform } = await hooks(2)
  const first = user([image('prompt')])
  const read = assistant(tool([image('result')], { output: '' }))
  const latest = assistant(tool([image('old'), pdf, image('a')]), tool([image('b')]))
  const history = [first, read, latest]
  const original = structuredClone(history)
  assert.deepEqual(await transform([first, read]), [first, read])
  const messages = await transform(history)
  assert.equal(messages[0].parts[0].type, 'text')
  assert.deepEqual(messages[1].parts[0].state.attachments, [])
  assert.match(messages[1].parts[0].state.output, /省略/)
  const result = messages[2].parts[0]
  assert.equal(result.callID, latest.parts[0].callID)
  assert.equal(result.state.input, latest.parts[0].state.input)
  assert.equal(result.state.output, 'read')
  assert.deepEqual(result.state.attachments, [pdf, image('a')])
  assert.equal(messages[2].parts[1], latest.parts[1])
  assert.deepEqual(history, original)
  assert.deepEqual(await transform([first, read]), [first, read])
})

test('compacted, unfinished and failed results do not spend the image budget', async () => {
  const { transform } = await hooks(1)
  const discarded = assistant(
    tool([image('pruned')], { time: { compacted: 123 } }),
    tool([image('pending')], { status: 'running' }),
    image('not-sent'),
  )
  const failed = assistant(tool([image('error')]))
  failed.info.error = { name: 'APIError' }
  const history = [user([image('a')]), discarded, failed]
  assert.deepEqual(await transform(history), history)
  const interrupted = assistant(tool([image('sent')]))
  interrupted.info.error = { name: 'MessageAbortedError' }
  const messages = await transform([...history, interrupted])
  assert.equal(messages[0].parts[0].type, 'text')
  assert.equal(messages.at(-1), interrupted)
})

test('rules match the current provider and full model ID, including after switching models', async () => {
  const { transform } = await hooks(1)
  const history = [user([image('a'), image('b')]), user([text], other)]
  assert.deepEqual(await transform(history), history)
  const request = { model: { providerID: 'gateway', id: 'vendor/vision' } }
  assert.equal((await transform(history, request))[0].parts[0].type, 'text')
  assert.equal((await transform([...history, user([text])]))[0].parts[0].type, 'text')
  assert.deepEqual(await transform([]), [])
  for (const invalid of [undefined, 0, -1, '1', 0.5]) {
    const plugin = await hooks(invalid)
    assert.deepEqual(await plugin.transform(history, request), history)
  }
})
