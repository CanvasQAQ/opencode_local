'use strict'

// Standalone, deterministic cursor-agent substitute. Never shipped with the app.
// Keep native state between actual processes to prove --resume reaches the
// original conversation, even when another one ran more recently.
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const args = process.argv.slice(2)
const text = args.pop()
const resume = args.find((s) => s.startsWith('--resume='))?.slice(9)
const id = resume || randomUUID()
const dir = process.env.MOCK_CURSOR_DIR
const print = (event) => process.stdout.write(JSON.stringify({ session_id: id, ...event }) + '\n')
function assistant(text) {
  print({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
}
async function main() {
  if (
    !dir ||
    !text ||
    !/^[a-f0-9-]{36}$/.test(id) ||
    !args.includes('-p') ||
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
  print({ type: 'system', subtype: 'init', cwd: process.cwd() })
  if (text === '模拟等待') {
    fs.writeFileSync(path.join(dir, id + '.pid'), String(process.pid))
    assistant('等待停止')
    await wait(30000)
  }
  if (text === '模拟中断') {
    assistant('未完成的回答')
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
  assistant(start)
  await wait(text.includes('慢回复') ? 1300 : 40)
  const body = text === '第一条是什么' ? history[0] : text
  assistant(body)
  print({ type: 'result', subtype: 'success', is_error: false, result: start + body })
}

main().catch(() => {
  process.exitCode = 1
})
