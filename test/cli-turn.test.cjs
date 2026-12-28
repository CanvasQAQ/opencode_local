'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createCliTurn } = require('../renderer/cli-turn.mjs')

test('finishing a parallel call leaves the current reasoning snapshot and answer intact', () => {
  const turn = createCliTurn({ mode: 'agent' })
  const tool = (id, status) => turn.receive({ type: 'tool', name: 'read', id, status })
  tool('one', 'running')
  tool('two', 'running')
  turn.receive({ type: 'thinking', text: '检查' })
  tool('one', 'completed')
  assert.equal(turn.activity().phase, 'thinking')
  turn.receive({ type: 'thinking', text: '检查文件', done: true })
  turn.receive({ type: 'text', text: '检查' })
  tool('two', 'completed')
  assert.equal(turn.activity().phase, 'writing')
  turn.receive({ type: 'text', text: '结束' })
  turn.finish('检查结束')
  assert.deepEqual(
    turn.parts.filter((p) => p.text).map((p) => p.text),
    ['检查文件', '检查结束'],
  )
})

test('failed plans restore the previous task list and preserve the tool error', () => {
  const turn = createCliTurn({ mode: 'plan' })
  const todos = [{ status: 'in_progress', content: '测试' }]
  turn.receive({ type: 'tool', name: 'updateTodos', id: 'a', status: 'completed', todos })
  const plan = {
    type: 'tool',
    name: 'createPlan',
    id: 'b',
    todos: [{ status: 'completed', content: '测试' }],
  }
  turn.receive({ ...plan, status: 'running', plan: '草稿' })
  assert.equal(turn.todos(), plan.todos)
  turn.receive({ ...plan, status: 'error', output: '权限不足' })
  turn.finish('保存计划失败')
  assert.equal(turn.todos(), todos)
  assert.equal(turn.info.hasPlan, false)
  assert.equal(turn.parts.at(-2).state.output, '权限不足')
})

test('late failures and interrupted updates do not erase other plans or a cleared task list', () => {
  const turn = createCliTurn({ mode: 'plan' })
  const plan = { type: 'tool', name: 'createPlan', plan: '计划', todos: [{ content: '检查' }] }
  turn.receive({ ...plan, id: 'a', status: 'running' })
  turn.receive({ ...plan, id: 'b', status: 'completed' })
  turn.receive({ type: 'tool', id: 'a', status: 'error' })
  assert.equal(turn.info.hasPlan, true)
  assert.equal(turn.todos(), plan.todos)
  turn.receive({ type: 'tool', name: 'updateTodos', id: 'c', todos: [], status: 'completed' })
  turn.receive({ ...plan, id: 'd', status: 'running' })
  turn.finish(undefined, true)
  assert.deepEqual(turn.todos(), [])
})
