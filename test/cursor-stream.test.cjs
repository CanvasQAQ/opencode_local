'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { cursorTurn } = require('../desktop/cursor-agent.cjs')
const { parseModels } = require('../desktop/cursor-models.cjs')

function trace() {
  const events = []
  const turn = cursorTurn({ text: 'question', bind: () => {}, emit: (e) => events.push(e) })
  const line = (data) => turn.line(JSON.stringify({ session_id: 'one', ...data }))
  const assistant = (text, meta) =>
    line({ type: 'assistant', message: { content: [{ type: 'text', text }] }, ...meta })
  const delta = (text) => assistant(text, { timestamp_ms: 3 })
  const tool = (name, args, result) =>
    line({
      type: 'tool_call',
      call_id: name,
      subtype: result ? 'completed' : 'started',
      tool_call: { [name + 'ToolCall']: { args, result } },
    })
  const preview = () =>
    events
      .filter((x) => x.type === 'text')
      .map((x) => x.text)
      .join('')
  return { turn, events, line, assistant, delta, tool, preview }
}

test('Cursor streaming keeps real repeats and suppresses pre-tool and final flushes', () => {
  const { turn, line, delta, assistant, preview, tool, events } = trace()
  line({ type: 'system', subtype: 'init', model: 'Example', apiKey: 'private' })
  line({ type: 'thinking', subtype: 'delta', text: '评估路径' })
  line({ type: 'thinking', subtype: 'completed' })
  delta('读')
  delta('读')
  delta('文件。')
  assistant('读读文件。', { model_call_id: 'a', timestamp_ms: 300 })
  assert.equal(preview(), '读读文件。')
  tool('read', { path: 'docs/设计.md', contents: 'private' })
  tool('read', undefined, { success: { totalLines: 10, content: 'private' } })
  delta('完成')
  delta('。')
  assistant('完成。')
  assistant('读读文件。完成。')
  assert.equal(preview(), '读读文件。完成。')
  line({
    type: 'result',
    result: '完成。',
    duration_ms: 3000,
    usage: { inputTokens: 240, outputTokens: 12, cacheReadTokens: 40, raw: 'private' },
  })
  assert.equal(turn.finish(0), '完成。')
  assert.deepEqual(events[0], { type: 'metadata', model: 'Example' })
  assert.equal(events[2].done, true)
  assert.deepEqual(events.at(-1), {
    type: 'metadata',
    duration: 3000,
    tokens: { input: 240, output: 12, read: 40 },
  })
  assert.equal(events.find((e) => e.type === 'tool').input.filePath, 'docs/设计.md')
  assert.ok(!JSON.stringify(events).includes('private'))
})

test('Cursor tools only expose bounded display fields, redact credentials and can fail without aborting the turn', () => {
  const { turn, line, tool, events } = trace()
  tool('shell', { command: 'TOKEN=private node check.js', env: { SECRET: 'private' } })
  tool('shell', undefined, {
    success: { exitCode: 1, stderr: 'Authorization: Bearer private', stdout: 'x'.repeat(6000) },
  })
  line({
    type: 'tool_call',
    call_id: 'a',
    subtype: 'started',
    tool_call: {
      function: { name: 'grep', arguments: JSON.stringify({ pattern: 'hello', path: 'src' }) },
    },
  })
  line({ type: 'tool_call', call_id: 'a', subtype: 'completed', is_error: true })
  tool('updateTodos', { todos: [{ content: '查找入口', status: 'TODO_STATUS_IN_PROGRESS' }] })
  line({ type: 'result', subtype: 'success', result: '已经检查' })
  assert.equal(turn.finish(0), '已经检查')
  assert.match(events[0].input.command, /node check\.js/)
  assert.equal(events[1].status, 'error')
  assert.match(events[1].output, /退出码 1/)
  assert.ok(events[1].output.length < 4500)
  assert.deepEqual(events[2].input, { filePath: 'src', query: 'hello' })
  assert.equal(events[3].status, 'error')
  assert.deepEqual(events[4].todos, [{ content: '查找入口', status: 'in_progress' }])
  assert.ok(!JSON.stringify(events).includes('private'))
})

test('Cursor keeps credentials and unbound events out of the UI and accepts legacy chunks', () => {
  const { turn, events, assistant, line, preview } = trace()
  turn.line(JSON.stringify({ type: 'assistant', message: { content: 'first' } }))
  assert.equal(events.length, 0)
  line({ type: 'system', subtype: 'init' })
  assistant('first part')
  assistant(' + second')
  assert.equal(preview(), 'first part + second')
  line({ type: 'result' })
  assert.equal(turn.finish(0), preview())
  const unbound = trace()
  unbound.turn.line(JSON.stringify({ type: 'assistant', message: { content: 'unbound' } }))
  assert.throws(() => unbound.turn.finish(0), /完整/)
  assert.equal(unbound.events.length, 0)
})

test('model list supports plain and colored CLI output, flags, JSON and parameterized slugs', () => {
  const raw =
    'Available models\r\n  auto - Auto (current, default)\n\u001b[31mmodel-v1 - Model 1\u001b[0m\n' +
    '  name[context=1m,effort=high] - 模型 2 (High)\n--force - Unsafe\nTip: use --model <id>\n'
  assert.deepEqual(parseModels(raw), [
    { key: 'auto', name: 'Auto', default: true, current: true },
    { key: 'model-v1', name: 'Model 1' },
    { key: 'name[context=1m,effort=high]', name: '模型 2 (High)' },
  ])
  assert.deepEqual(parseModels('{"models":["default",{"id":"model-v1","name":"Model 1"}]}'), [
    { key: 'default', name: 'default' },
    { key: 'model-v1', name: 'Model 1' },
  ])
  assert.deepEqual(parseModels('API key: private\nLogin required\n'), [])
})

test('models subcommand fallback runs only when it is explicitly advertised', async () => {
  const { inspectCursor } = require('../desktop/cursor-models.cjs')
  for (const advertised of [false, true]) {
    const calls = []
    const result = await inspectCursor(
      {
        runAgent: async ({ argv, inspect }, line) => {
          assert.ok(inspect)
          const option = argv[1]
          calls.push(option)
          if (option === '--help')
            line(
              '--print --output-format --mode=<mode> --model=<model>\n' +
                (advertised ? '  models   List models' : ''),
            )
          if (option === '--list-models') return 1
          if (option === 'models') line('fresh-model - Fresh')
          return 0
        },
      },
      '/demo',
      new AbortController().signal,
    )
    assert.equal(calls.includes('models'), advertised)
    assert.equal(result.models.length, Number(advertised))
    assert.ok(result.modes && result.model && !result.partial)
  }
})

test('Cursor can supply the plan in a tool call, the result or both', () => {
  for (const result of ['', '概览', '概览\n\n## 计划']) {
    const { turn, line, tool } = trace()
    tool('createPlan', { plan: '## 计划', name: '标题' })
    tool('createPlan', { plan: '## 计划', name: '标题' }, { success: {} })
    line({ type: 'result', result })
    const answer = turn.finish(0)
    assert.equal(answer.match(/## 计划/g)?.length, 1)
    if (result) assert.match(answer, /概览/)
  }
  const failed = trace()
  failed.tool('createPlan', { plan: '草稿' })
  failed.tool('createPlan', {}, { error: { message: 'unable to save' } })
  failed.line({ type: 'result', result: '未能完成计划' })
  assert.equal(failed.turn.finish(0), '未能完成计划')
})

test('renderer keeps interleaved parts and parallel calls, closes cancelled states, and trusts the final correction', async () => {
  const { createCliTurn } = await import('../renderer/cli-turn.mjs')
  const turn = createCliTurn({ mode: 'plan', model: 'custom' })
  turn.receive({ type: 'ready' })
  turn.receive({ type: 'thinking', text: '检查项目' })
  turn.receive({ type: 'text', text: '准备' })
  const tool = { type: 'tool', name: 'read', status: 'running', input: { filePath: 'index.js' } }
  turn.receive({ ...tool, id: 'one' })
  turn.receive({ ...tool, id: 'two' })
  assert.equal(turn.activity().count, 2)
  assert.ok(turn.parts[0].closed)
  turn.receive({ type: 'tool', id: 'one', status: 'completed', output: '行数 42' })
  assert.equal(turn.activity().tool.id, 'two')
  assert.equal(turn.parts[2].file, 'index.js')
  turn.receive({ type: 'text', text: '草稿' })
  turn.finish('准备最终版')
  assert.deepEqual(
    turn.parts.map((p) => p.type),
    ['reasoning', 'text', 'tool', 'tool', 'text'],
  )
  assert.equal(turn.parts.at(-1).text, '最终版')
  assert.equal(turn.parts[3].state.status, 'ended')
  assert.equal(turn.info.toolCount, 2)
  const partial = createCliTurn({ mode: 'ask' })
  partial.receive({ ...tool, id: 'one' })
  partial.finish()
  assert.equal(partial.parts[0].state.status, 'error')
})

test('filtered CLI errors offer guidance without reflecting account or prompt data', async () => {
  for (const [code, hint] of [
    ['AUTHENTICATION_REQUIRED', /登录/],
    ['model_not_found', /模型不可用/],
    ['rate_limit', /频繁/],
    ['quota_exceeded', /用量/],
    ['CONTEXT_LENGTH_EXCEEDED', /上下文/],
  ]) {
    const { turn, line, events } = trace()
    line({ type: 'result', is_error: true, result: code + ' -- private user@example.org' })
    assert.throws(
      () => turn.finish(1),
      (e) => hint.test(e.message) && !e.message.includes('private'),
    )
    assert.equal(events.length, 0)
  }
  const { inspectCursor } = require('../desktop/cursor-models.cjs')
  const info = await inspectCursor(
    {
      runAgent: async (_, line) => {
        line('Authentication required -- private: user@example.org')
        return 1
      },
    },
    '/demo',
    new AbortController().signal,
  )
  assert.match(info.issue, /登录/)
  assert.doesNotMatch(JSON.stringify(info), /private|example.org/)
})

test('completed tools prefer the full todo snapshot and still show failed shell exits', () => {
  const { events, tool } = trace()
  tool(
    'updateTodos',
    { todos: [] },
    { success: { todos: [{ content: '保存', status: 'TODO_STATUS_CANCELLED' }] } },
  )
  assert.deepEqual(events[0].todos, [{ content: '保存', status: 'cancelled' }])
  tool(
    'shell',
    { command: 'run --password "private password"' },
    { failure: { exitCode: 17, stderr: 'Cookie: private\nno files matched' } },
  )
  assert.equal(events[1].status, 'error')
  assert.match(events[1].output, /退出码 17/)
  assert.match(events[1].output, /no files matched/)
  assert.doesNotMatch(JSON.stringify(events), /private/)
})

test('result snapshots can add separators between tool-delimited text blocks', async () => {
  const { createCliTurn } = await import('../renderer/cli-turn.mjs')
  const turn = createCliTurn({ mode: 'agent' })
  for (const [index, text] of ['先看项目。', '然后测试。', '还在输出'].entries()) {
    turn.receive({ type: 'text', text })
    if (index !== 2)
      turn.receive({ type: 'tool', name: 'shell', id: String(index), status: 'completed' })
  }
  turn.finish('先看项目。\n\n然后测试。\n\n测试通过。')
  assert.deepEqual(
    turn.parts.filter((p) => p.type === 'text').map((p) => p.text.trim()),
    ['先看项目。', '然后测试。', '测试通过。'],
  )
})

test('effort groups only reference real IDs and do not invent a default for an isolated suffix', () => {
  const models = parseModels(
    JSON.stringify([
      'base',
      'base-high',
      'base-low',
      'other',
      'other-max',
      'solo-high',
      'family[context=1m]',
      'family[context=1m,effort=xhigh]',
    ]),
  )
  assert.deepEqual(models[0].variants, { low: 'base-low', high: 'base-high' })
  assert.equal(models[1].base, 'base')
  assert.equal(models[1].effort, 'high')
  assert.equal(models[3].variants, undefined)
  assert.equal(models[4].base, undefined)
  assert.equal(models[5].base, undefined)
  assert.deepEqual(models[6].variants, { xhigh: 'family[context=1m,effort=xhigh]' })
})

test('a completed reasoning summary does not repeat its deltas and stop preserves the interrupted trace', async () => {
  const { createCliTurn } = await import('../renderer/cli-turn.mjs')
  const turn = createCliTurn({ mode: 'agent' })
  turn.receive({ type: 'thinking', text: '定位入口' })
  turn.receive({ type: 'thinking', text: '定位入口并核对配置', done: true })
  turn.receive({ type: 'tool', name: 'shell', id: 'test', status: 'running' })
  turn.finish(undefined, true)
  assert.equal(turn.parts[0].text, '定位入口并核对配置')
  assert.equal(turn.parts[1].state.status, 'stopped')
})
