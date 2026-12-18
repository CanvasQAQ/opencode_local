const assert = require('node:assert/strict')
const test = require('node:test')

const text = (value, id = 'a') => ({ id, type: 'text', text: value })

test('legacy reasoning can stream across deltas and parts without exposing hidden prompts', async () => {
  const { messageParts } = await import('../renderer/message-parts.mjs')
  const head = text('<thi')
  assert.deepEqual(messageParts([head], false, false), [])
  const parts = [
    head,
    { id: 'empty', type: 'text' },
    text('nk>检查 `</think>` 和\n```xml\n</think>\n```\n</thi', 'b'),
  ]
  const [stream] = messageParts(parts, false, false)
  assert.equal(stream.type, 'reasoning')
  assert.equal(stream.closed, false)
  assert.equal(stream.text, '检查 `</think>` 和\n```xml\n</think>\n```\n')
  const markdown = '**结果**\r\n\r\n`<think>`'
  parts.push(
    text('nk>\r\n\r\n' + markdown, 'c'),
    text('### 第二段', 'd'),
    { ...text('hidden'), synthetic: true },
    { ...text('omitted'), ignored: true },
    { type: 'reasoning', text: 'hidden', ignored: true },
  )
  const [reasoning, answer, ...rest] = messageParts(parts, false, true)
  assert.equal(reasoning.id, stream.id)
  assert.equal(reasoning.closed, true)
  assert.equal(reasoning.text, stream.text)
  assert.equal(answer.text, markdown)
  assert.deepEqual(rest, [text('### 第二段', 'd')])
  assert.deepEqual(head, text('<thi'))
})

test('normal Markdown and incomplete examples stay literal, structured reasoning stays separate', async () => {
  const { messageParts } = await import('../renderer/message-parts.mjs')
  const tag = '<think>示例</think>'
  const literal = [text(tag)]
  assert.deepEqual(messageParts(literal, true, true), literal)
  for (const value of [
    '我们可以使用 ' + tag,
    '    ' + tag,
    '> ' + tag,
    '\\' + tag,
    '`' + tag + '`',
    '```xml\n' + tag + '\n```',
    '<think>没有结束标签',
    '<think>只有 `</think>` 示例',
  ]) {
    const parts = [text(value)]
    assert.deepEqual(messageParts(parts, false, true), parts)
  }
  const structured = { id: 'r', type: 'reasoning', text: tag + '备注' }
  const tool = { id: 't', type: 'tool', state: { output: tag } }
  const result = messageParts([structured, tool, text('正文')], false, true)
  assert.deepEqual(
    result.map((p) => p.type),
    ['reasoning', 'tool', 'text'],
  )
  assert.equal(result[0].text, '示例备注')
  assert.equal(result[1], tool)
})
