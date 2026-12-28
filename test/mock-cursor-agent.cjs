'use strict'

// Standalone, deterministic cursor-agent substitute. Never shipped with the app.
// Keep native state between actual processes to prove --resume reaches the
// original conversation, even when another one ran more recently.
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const args = process.argv.slice(2)
const legacy = process.env.MOCK_CURSOR_PROFILE === 'legacy'
if (args.length === 1 && args[0] === '--help') {
  console.log(
    '-p, --print --output-format <format>' +
      (legacy ? '' : ' --model <name> --mode <mode> --stream-partial-output'),
  )
  return
}
if (args.length === 1 && args[0] === '--list-models') {
  if (legacy || process.env.MOCK_CURSOR_PROFILE === 'unavailable') {
    console.error('private credentials and workspace paths')
    process.exitCode = 1
    return
  }
  console.log('Available models:\n\x1b[34mauto\x1b[0m - Auto (current, default)')
  if (process.env.MOCK_CURSOR_HOST === 'second.example') console.log('remote-two - Second Model')
  else
    console.log(
      'composer-2 - Composer 2\nsonnet-4.6 - Sonnet 4.6\ngpt-5.4 - GPT-5.4\ngpt-5.4-low - GPT-5.4 Low\ngpt-5.4-high - GPT-5.4 High',
    )
  return
}
const text = args.pop()
const resume = args.find((s) => s.startsWith('--resume='))?.slice(9)
const id = resume || randomUUID()
const dir = process.env.MOCK_CURSOR_DIR
const print = (event) => process.stdout.write(JSON.stringify({ session_id: id, ...event }) + '\n')
function assistant(text, extra = {}) {
  print({
    type: 'assistant',
    ...extra,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  })
}
async function trace() {
  const delta = (text) => assistant(text, { timestamp_ms: Date.now() })
  const tool = (name, call_id, args, result) =>
    print({
      type: 'tool_call',
      subtype: result ? 'completed' : 'started',
      call_id,
      tool_call: { [name + 'ToolCall']: { args, result } },
    })
  const tasks = (id, done) => {
    const todos = [
      { content: '核对会话恢复逻辑', status: 'TODO_STATUS_COMPLETED' },
      { content: '运行回归测试', status: done ? 'completed' : 'in_progress' },
    ]
    tool('updateTodos', id, { todos })
    tool('updateTodos', id, { todos }, { success: {} })
  }
  print({ type: 'thinking', subtype: 'delta', text: '先定位恢复入口，再验证会话之间的隔离。' })
  await wait(400)
  print({ type: 'thinking', subtype: 'completed' })
  const note = '我先看一下恢复会话时如何选择历史记录。'
  delta(note.slice(0, 6))
  await wait(180)
  delta(note.slice(6))
  assistant(note, { timestamp_ms: Date.now(), model_call_id: 'mc1' })
  const read = { path: 'src/index.js' }
  tool('read', 'read-1', read)
  await wait(800)
  tool('read', 'read-1', read, { success: { totalLines: 104, content: 'private file body' } })
  tasks('task-1', false)
  const cmd = { command: 'npm test -- session' }
  tool('shell', 'shell-1', cmd)
  await wait(2100)
  tool('shell', 'shell-1', cmd, {
    success: { exitCode: 0, stdout: '12 tests passed\nAPI_KEY=hidden-credential' },
  })
  tasks('task-2', true)
  const answer = '恢复时使用了原会话 ID。**12 项测试全部通过**，没有串到其他会话。'
  for (const chunk of [
    answer.slice(0, 6),
    answer.slice(6, 15),
    answer.slice(15, 26),
    answer.slice(26),
  ]) {
    delta(chunk)
    await wait(340)
  }
  assistant(answer, { model_call_id: 'mc2' })
  print({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: answer,
    duration_ms: 4800,
    usage: { inputTokens: 1430, outputTokens: 177, cacheReadTokens: 695, cacheWriteTokens: 203 },
  })
}
async function main() {
  if (
    !dir ||
    !text ||
    !/^[a-f0-9-]{36}$/.test(id) ||
    !args.includes('-p') ||
    legacy === args.includes('--stream-partial-output') ||
    (legacy && args.some((arg) => arg.startsWith('--mode'))) ||
    args[args.indexOf('--output-format') + 1] !== 'stream-json' ||
    args.filter((x) => x === '--force').length !== 1 ||
    (text.startsWith('-') && args.at(-1) !== '--') ||
    args.some((x) => ['--trust', '--yolo', '-f', '--continue'].includes(x))
  )
    process.exit(2)
  if (text === '模拟未登录') {
    process.stderr.write('private credentials and workspace paths\n')
    process.exit(1)
  }
  const file = path.join(dir, id + '.json')
  const history = resume ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
  history.push(text)
  fs.writeFileSync(file, JSON.stringify(history))
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'auto'
  print({ type: 'system', subtype: 'init', cwd: process.cwd(), model })
  if (text === '检查会话恢复逻辑并运行测试') return trace()
  if (text === '模拟等待') {
    fs.writeFileSync(path.join(dir, id + '.pid'), String(process.pid))
    assistant('等待停止')
    await wait(30000)
  }
  if (text === '模拟中断') {
    assistant('未完成的回答')
    return
  }
  if (text === '制定实现计划') {
    const note = '本次分两步实施。'
    assistant(note, { timestamp_ms: Date.now() })
    const args = { name: '会话恢复', plan: '## 实施计划\n\n1. 核对原会话 ID\n2. 运行隔离测试' }
    for (const subtype of ['started', 'completed'])
      print({
        type: 'tool_call',
        subtype,
        call_id: 'plan-1',
        tool_call: { createPlanToolCall: { args } },
      })
    print({ type: 'result', subtype: 'success', result: note })
    return
  }
  if (text === '模拟工具') {
    print({
      type: 'tool_call',
      subtype: 'started',
      call_id: 'call-1',
      tool_call: { readToolCall: {} },
    })
    print({
      type: 'tool_call',
      subtype: 'completed',
      call_id: 'call-1',
      tool_call: { readToolCall: {} },
    })
  }
  const start = '第' + history.length + '轮 · '
  assistant(start, legacy ? {} : { timestamp_ms: Date.now() })
  await wait(text.includes('慢回复') ? 1300 : 40)
  const body = text === '第一条是什么' ? history[0] : text
  assistant(body, legacy ? {} : { timestamp_ms: Date.now() })
  if (!legacy) assistant(start + body)
  print({ type: 'result', subtype: 'success', is_error: false, result: start + body })
}

main().catch(() => {
  process.exitCode = 1
})
