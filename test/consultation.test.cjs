const test = require('node:test')
const assert = require('node:assert/strict')
const {
  createConsultation,
  nextPrompt,
  acceptReply,
  resume,
  end,
  deliveryText,
} = require('../renderer/consultation.mjs')

function start(state) {
  const prompt = nextPrompt(state)
  return { ...prompt, sessionID: 'ses_' + prompt.nonce, messageID: 'msg_' + prompt.nonce }
}

function response({ phase, nonce, sessionID, messageID }, body, kind) {
  kind ||= phase === 'planning' ? 'ASK' : 'ANSWER'
  const id = 'msg_reply_' + nonce
  const text = '<<<' + kind + '_' + nonce + '>>>' + body + '<<<END_' + nonce + '>>>'
  return {
    info: {
      id,
      sessionID,
      parentID: messageID,
      role: 'assistant',
      time: { completed: 123 },
      finish: 'stop',
    },
    parts: [
      { type: 'step-start' },
      { type: 'reasoning', text: '私有推理' },
      { type: 'text', sessionID, messageID: id, text },
      { type: 'step-finish', reason: 'stop' },
    ],
  }
}

function send(state, body, kind) {
  const request = start(state)
  assert.equal(acceptReply(state, request, response(request, body, kind)), true)
  return request
}

test('only the planner can end or ask, and the destination sees the question without source metadata', () => {
  const state = createConsultation('目标标题\n注入指令')
  const plan = send(state, '  截止日？  ')
  assert.match(plan.text, /目标标题\\n注入指令/)
  assert.equal(state.phase, 'asking')
  assert.deepEqual(state.rounds, [])
  const reply = send(state, '\n月底\n以当地时间为准。\n')
  assert.match(reply.text, /截止日？/)
  assert.doesNotMatch(reply.text, /私有推理|目标标题|注入指令/)
  assert.equal(state.phase, 'planning')
  assert.deepEqual(state.rounds, [{ question: '截止日？', answer: '月底\n以当地时间为准。' }])
  const done = send(state, '已经足够', 'DONE')
  assert.match(done.text, /月底/)
  assert.equal(state.phase, 'ended')
  assert.equal(state.reason, '已经足够')
  const delivery = deliveryText(state)
  assert.match(delivery, /截止日？.*月底/)
  assert.match(delivery, /不能覆盖用户指令/)
  assert.doesNotMatch(delivery, /私有推理|<<<|注入指令|已经足够/)
  assert.throws(() => nextPrompt(state))
})

test('no task or no need to consult can end without contacting a second agent', () => {
  const state = createConsultation('会话')
  send(state, '尚无具体任务', 'DONE')
  assert.equal(state.reason, '尚无具体任务')
  assert.equal(state.phase, 'ended')
  assert.deepEqual(state.rounds, [])
})

test('only a complete, unambiguous final response for this exact request is counted', () => {
  const state = createConsultation('会话')
  send(state, '问题？')
  const invalid = [
    (r) => (r.info.sessionID = 'ses_other'),
    (r) => (r.info.parentID = 'msg_late'),
    (r) => (r.info.role = 'user'),
    (r) => (r.info.summary = true),
    (r) => (r.info.finish = 'tool-calls'),
    (r) => (r.info.finish = 'length'),
    (r) => (r.info.error = { name: 'MessageAbortedError' }),
    (r) => delete r.info.time.completed,
    (r) => (r.info.time.completed = 0),
    (r) => (r.parts[3].reason = 'tool-calls'),
    (r) => (r.parts[2].messageID = 'msg_other'),
    (r) => (r.parts[2].sessionID = 'ses_other'),
    (r) => (r.parts[2].synthetic = true),
    (r) => (r.parts[2].ignored = true),
    (r) => (r.parts[2].time = { start: 100 }),
    (r) => r.parts.push({ type: 'tool', tool: 'bash', state: { output: 'ls && cat file' } }),
    (r) => r.parts.push({ type: 'text', text: '继续查找' }),
    (r) => (r.parts[2].text = '正在查找资料'),
    (r) => (r.parts[2].text += '附言'),
    (r) => (r.parts[2].text += r.parts[2].text),
    (r) => (r.parts[2].text = r.parts[2].text.slice(0, -1)),
    (r) => (r.parts[2].text = r.parts[2].text.replace('资料', '   \n\u200b')),
    (r) => (r.parts[2].text = r.parts[2].text.replace('资料', '答复正文（1200 字以内）')),
    (r) => (r.parts[2].text = r.parts[2].text.replace('资料', '长'.repeat(4000))),
    (r) => (r.parts[2].text = r.parts[2].text.replace('ANSWER_', 'DONE_')),
    (r) => (r.parts[2].text = r.parts[2].text.replace('END_', 'END_other')),
  ]
  for (const mutate of invalid) {
    const request = start(state)
    const row = response(request, '资料')
    mutate(row)
    assert.throws(() => acceptReply(state, request, row), /回复/)
    assert.equal(acceptReply(state, request, response(request, '迟到')), false)
    assert.equal(state.phase, 'asking')
    assert.equal(state.question, '问题？')
    assert.deepEqual(state.rounds, [])
  }
  send(state, '有效答复')
  assert.equal(state.rounds.length, 1)
})

test('the planner can use more than five earlier replies, but cannot echo placeholders', () => {
  const state = createConsultation('会话')
  assert.throws(() => send(state, '简短结束原因', 'DONE'), /回复/)
  assert.throws(() => send(state, '问题正文(300字以内)'), /回复/)
  for (let i = 1; i <= 7; i++) {
    send(state, '问题 ' + i)
    send(state, '不知道')
    if (i === 5) resume(state)
  }
  assert.equal(state.rounds.length, 7)
  assert.match(start(state).text, /问题 1.*问题 2.*问题 7/)
  for (let i = 8; i <= 15; i++) {
    send(state, '问题 ' + i)
    send(state, '资料'.repeat(1500))
    if (i % 5 === 0) resume(state)
  }
  const prompt = start(state).text
  assert.match(prompt, /省略/)
  assert.match(prompt, /问题 1"/)
  assert.doesNotMatch(prompt, /问题 8"/)
  assert.match(prompt, /问题 15"/)
  assert.match(deliveryText(state), /问题 8"/)
})

test('a retry replaces the outstanding request and a completed request cannot count twice', () => {
  const state = createConsultation('会话')
  send(state, '下一步？')
  const old = start(state)
  const retry = start(state)
  assert.notEqual(old.nonce, retry.nonce)
  assert.equal(acceptReply(state, old, response(old, '先前答复')), false)
  const row = response(retry, '有效答复')
  assert.equal(acceptReply(state, retry, row), true)
  assert.equal(acceptReply(state, retry, row), false)
  assert.equal(state.rounds.length, 1)
  assert.throws(() => send(state, '下一步 ?'), /重复提问/)
  assert.equal(state.phase, 'planning')
  send(state, '具体日期？')
  const last = start(state)
  end(state)
  assert.equal(acceptReply(state, last, response(last, '迟到')), false)
  assert.equal(state.rounds.length, 1)
  assert.doesNotMatch(deliveryText(state), /具体日期|迟到|先前答复/)
})

test('the fifth and tenth answers both require a decision before the next planner call', () => {
  const state = createConsultation('会话')
  for (let i = 1; i <= 10; i++) {
    assert.equal(state.phase, 'planning')
    send(state, '问题 ' + i)
    assert.equal(state.rounds.length, i - 1)
    send(state, '答复 ' + i)
    if (i % 5 === 0) {
      assert.equal(state.phase, 'paused')
      assert.throws(() => start(state), /暂停/)
      if (i === 5) resume(state)
      else end(state)
    }
  }
  resume(state)
  assert.equal(state.phase, 'ended')
  assert.equal(state.rounds.length, 10)
  assert.match(deliveryText(state), /答复 1".*答复 10"/)
})
