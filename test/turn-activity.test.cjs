const assert = require('node:assert/strict')
const test = require('node:test')

const {
  groupTurns,
  turnSummary,
  formatDuration,
  responseProgress,
  toolStatus,
} = require('../renderer/turn-activity.mjs')
const { createCliTurn } = require('../renderer/cli-turn.mjs')

const row = (id, parts, fields) => ({ m: { id, role: 'assistant', ...fields }, parts })
const text = (text) => ({ type: 'text', text })
const tool = (tool, status = 'completed') => ({ type: 'tool', tool, state: { status } })

test('only one live indicator owns the request from submission to a terminal event', () => {
  const user = { role: 'user' }
  const reply = { role: 'assistant' }
  const busy = (m, opts) => responseProgress(m, { busy: true, ...opts })
  assert.equal(busy(user).target, 'session')
  assert.equal(busy(user, { task: true }).target, 'task')
  assert.equal(busy(reply, { task: true }).target, 'turn')
  assert.equal(busy(reply, { retry: true, task: true }).label, '服务端正在重试')
  assert.equal(busy(reply, { waiting: '等待回答', stopping: true }).label, '正在停止')
  assert.equal(busy(user, { waiting: '等待审批' }), null)
  assert.equal(responseProgress(reply, { busy: false }), null)
  const step = { ...reply, finish: 'tool-calls', time: { completed: 123 } }
  assert.equal(busy(step).target, 'turn')
  assert.equal(busy(step, { submitting: true }).target, 'session')
  assert.equal(busy({ ...step, finish: 'stop' }), null)
  assert.equal(busy({ ...reply, error: { name: 'APIError' } }), null)
  assert.equal(busy({ ...reply, time: { completed: 123 } }), null)
})

test('unsettled tools reflect waits, aborts and lost status without changing the event data', () => {
  const message = row('a', [text('检查中'), tool('bash', 'running')])
  const state = (overrides) => {
    const [turn] = groupTurns([message])
    const item = turn.items[0]
    const progress = responseProgress(item.m, { busy: true, ...overrides })
    return toolStatus(item.activity[0].state.status, item, progress)
  }
  assert.equal(state(), 'running')
  assert.equal(state({ waiting: '等待审批' }), 'pending')
  assert.equal(state({ busy: false }), 'unknown')
  assert.equal(state(), 'running')
  message.m.finish = 'tool-calls'
  message.m.time = { completed: 123 }
  assert.equal(state(), 'ended')
  const summary = turnSummary(groupTurns([message])[0], 234, true)
  assert.equal(summary.label, '正在处理')
  assert.equal(summary.parallel, 0)
  message.m.error = { name: 'MessageAbortedError' }
  assert.equal(state(), 'stopped')
  assert.equal(message.parts[1].state.status, 'running')
})

test('OpenCode groups one request across messages and keeps replies and deliverables outside', () => {
  const user = row('q', [text('请求')], { role: 'user' })
  const read = tool('read')
  const file = { url: 'file:///work/plot.png', filename: 'plot.png' }
  read.state.attachments = [null, {}, file]
  const step = row(
    'a',
    [
      { type: 'step-start' },
      text('进度'),
      read,
      { type: 'patch' },
      text(' '),
      { ...tool('secret'), synthetic: true },
      { ...tool('ignored'), ignored: true },
    ],
    { parentID: 'q', finish: 'tool-calls', time: { created: 1000, completed: 2000 } },
  )
  const last = row('b', [tool('bash'), text('结果')], {
    parentID: 'q',
    finish: 'stop',
    time: { created: 2200, completed: 4500 },
  })
  const [question, turn] = groupTurns([user, step, last])
  assert.notEqual(question.key, turn.key)
  assert.equal(turn.key, groupTurns([last])[0].key)
  assert.equal(turn.key, groupTurns([user, step])[1].key)
  assert.equal(turn.items[0].parts, step.parts)
  assert.equal(turn.items[0].m, step.m)
  assert.deepEqual(turn.items[0].activity, [text('进度'), read])
  assert.deepEqual(
    turn.items.flatMap((item) => item.body),
    [{ ...file, type: 'file' }, text('结果')],
  )
  assert.equal(file.type, undefined)
  assert.equal(turnSummary(question), null)
  assert.deepEqual(turnSummary(turn, 6000, true), {
    label: '执行过程',
    count: 2,
    failed: 0,
    stopped: false,
    parallel: 0,
    live: false,
    duration: '3 秒',
    changedFiles: 0,
  })
  const busy = turnSummary(groupTurns([step])[0], 3000, true)
  assert.equal(busy.live, true)
  assert.equal(busy.duration, '2 秒')
})

test('history and unrelated requests are isolated, even if the session is busy', () => {
  const rows = [
    row('a', [tool('bash', 'running')], { parentID: 'q' }),
    row('b', [text('另一个请求')], { parentID: 'other' }),
    row('c', [text('新请求')], { role: 'user' }),
    row('d', [tool('read')], { parentID: 'q' }),
    row('e', [tool('read')]),
    row('f', [text('进度')], { finish: 'tool-calls' }),
    row('g', [text('结果')], { finish: 'stop' }),
    row('h', [tool('shell')], { cli: {} }),
    row('i', [tool('shell')], { cli: {} }),
  ]
  const turns = groupTurns(rows)
  assert.deepEqual(
    turns.map((t) => t.items.map((i) => i.m.id)),
    [['a'], ['b'], ['c'], ['d'], ['e', 'f', 'g'], ['h'], ['i']],
  )
  assert.equal(new Set(turns.map((t) => t.key)).size, turns.length)
  assert.equal(turnSummary(turns[0], 1000, true).live, false)
  assert.equal(turnSummary(turns[0]).parallel, 0)
  assert.equal(turnSummary(turns.at(-1), 1000, false).live, false)
})

test('Cursor streams parallel actions without exposing commands, paths or extra tool rows', () => {
  const cli = createCliTurn({ mode: 'agent' }, 1000)
  const current = () => groupTurns([row('reply', cli.parts, { cli: cli.info })])[0]
  const summary = () => turnSummary(current(), 2500)
  cli.receive({ type: 'text', text: '开始' })
  assert.equal(summary(), null)
  cli.receive({ type: 'thinking', text: '检查结果' })
  assert.equal(summary().label, '正在思考')
  const read = { type: 'tool', id: 'r', name: 'read', input: { filePath: '/private/path' } }
  const shell = { type: 'tool', id: 's', name: 'shell', input: { command: 'private command' } }
  cli.receive({ ...read, status: 'running' })
  assert.equal(summary().label, '正在读取文件')
  cli.receive({ ...shell, status: 'running' })
  assert.deepEqual(summary(), {
    label: '正在执行命令',
    count: 2,
    failed: 0,
    stopped: false,
    parallel: 2,
    live: true,
    duration: '1 秒',
    changedFiles: 0,
  })
  cli.receive({ ...read, status: 'completed' })
  cli.receive({ ...shell, status: 'error' })
  cli.receive({ type: 'text', text: '结果' })
  assert.equal(summary().label, '正在生成回复')
  assert.equal(summary().parallel, 0)
  cli.receive({ type: 'metadata', duration: 62100 })
  cli.finish('结果')
  const [done] = groupTurns([row('reply', cli.parts, { cli: cli.info, time: { completed: 5000 } })])
  assert.deepEqual(done.items[0].body, [text('结果')])
  assert.deepEqual(done.items[0].activity[0], text('开始'))
  assert.equal(done.items[0].activity.at(-1).state.title, 'private command')
  assert.equal(turnSummary(done).failed, 1)
  assert.equal(turnSummary(done).count, 2)
  assert.equal(turnSummary(done, 7000, true).live, false)
  assert.equal(turnSummary(done).duration, '1 分 2 秒')
})

test('Cursor keeps a plan prefix that was part of the final response', () => {
  const cli = createCliTurn({ mode: 'plan' }, 1000)
  cli.receive({ type: 'text', text: '先做两项检查。' })
  cli.receive({ type: 'tool', name: 'createPlan', status: 'completed', id: 'p', plan: '## 计划' })
  cli.finish('先做两项检查。\n\n## 计划')
  const [turn] = groupTurns([row('reply', cli.parts, { cli: cli.info, time: { completed: 2000 } })])
  assert.deepEqual(
    turn.items[0].body.map((p) => p.text.trim()),
    ['先做两项检查。', '## 计划'],
  )
  assert.equal(turn.items[0].activity.length, 1)
})

test('progress text stays visible without an unambiguous complete answer and after a revert', () => {
  const cache = new WeakMap()
  const step = row('a', [text('中间说明'), tool('read')], { parentID: 'q', finish: 'tool-calls' })
  const final = row('b', [text('结果')], {
    parentID: 'q',
    finish: 'stop',
    time: { completed: 3000 },
  })
  const body = (...rows) => groupTurns(rows, cache)[0].items.flatMap((item) => item.body)
  assert.deepEqual(body(step, final), [text('结果')])
  assert.deepEqual(body(step), [text('中间说明')])
  assert.deepEqual(body(step, { ...final, parts: [text('  ')] }), [text('中间说明')])
  const interrupted = { ...final, m: { ...final.m, error: { name: 'MessageAbortedError' } } }
  assert.deepEqual(body(step, interrupted), [text('中间说明'), text('结果')])
  const plain = { ...step, parts: [text('第一段')] }
  assert.deepEqual(body(plain, final), [text('第一段'), text('结果')])
  const cursor = row('c', [text('进度'), tool('shell'), text('结果')], { cli: {} })
  assert.deepEqual(body(cursor), [text('进度'), text('结果')])
  cursor.m.time = { completed: 6000 }
  cursor.parts = [text('进度'), tool('shell'), text(' ')]
  assert.deepEqual(body(cursor), [text('进度')])
})

test('file counts use only successful, explicit, distinct edit targets', () => {
  const edit = (name, filePath, status = 'completed') => ({
    type: 'tool',
    tool: name,
    state: { status, input: { filePath } },
  })
  const patch = tool('apply_patch')
  patch.state.metadata = {
    files: [
      { filePath: '/project/src/index.js' },
      { filePath: 'src/old.js', movePath: 'src/new.js' },
      { relativePath: 'test/demo.test.cjs' },
      null,
    ],
  }
  const msg = row(
    'a',
    [
      edit('read', 'README.md'),
      edit('edit', './src/index.js'),
      edit('write', 'src/old.js'),
      patch,
      edit('multiEdit', 'src/new.js'),
      edit('replace', 'unwritten.js', 'error'),
      edit('write', 'pending.js', 'running'),
      edit('shell', 'incidental.js'),
      tool('edit'),
    ],
    { path: { cwd: '/project' } },
  )
  const summary = turnSummary(groupTurns([msg])[0])
  assert.equal(summary.changedFiles, 3)
  assert.equal(summary.failed, 1)
  assert.doesNotMatch(JSON.stringify(summary), /project|index.js|README/)
})

test('cache skips live parts, preserves legacy reasoning boundaries and refreshes on edits', () => {
  const cache = new WeakMap()
  const message = row('reply', [text('<thi')])
  const current = () => groupTurns([message], cache)[0]
  assert.equal(turnSummary(current()), null)
  message.parts[0].text = '<think>过程</think>正文'
  message.complete = true
  const [item] = current().items
  assert.equal(current().items[0], item)
  assert.equal(item.activity[0].text, '过程')
  assert.equal(item.body[0].text, '正文')
  assert.equal(turnSummary(current()).label, '已思考')
  message.parts = [{ type: 'reasoning', text: ' ' }, text('更新')]
  assert.equal(turnSummary(current()), null)
  assert.deepEqual(current().items[0].body, [text('更新')])
})

test('interrupted tools do not spin or reveal the tool name in the summary', () => {
  const message = row('reply', [tool('private_tool_name', 'running')])
  assert.equal(turnSummary(groupTurns([message])[0]).label, '正在调用工具')
  message.m.error = { name: 'MessageAbortedError' }
  const summary = turnSummary(groupTurns([message])[0], 1234, true)
  assert.equal(summary.stopped, true)
  assert.equal(summary.live, false)
  assert.equal(summary.duration, '')
  assert.equal(formatDuration(-5000), '')
  assert.equal(formatDuration(0), '0 秒')
})

test('a lone reasoning summary uses reasoning duration instead of full reply time', () => {
  const thought = { type: 'reasoning', text: '思考', time: { start: 1000, end: 4000 } }
  const message = row('reply', [thought, text('正文')], {
    time: { created: 1000, completed: 11000 },
  })
  const summary = turnSummary(groupTurns([message])[0])
  assert.equal(summary.count, 0)
  assert.equal(summary.duration, '3 秒')
  assert.equal(summary.label, '已思考')
})
