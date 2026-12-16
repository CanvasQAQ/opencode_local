const test = require('node:test')
const assert = require('node:assert/strict')
const { contextUsage, sessionCost } = require('../renderer/usage.mjs')
const tokens = { input: 100, output: 20, reasoning: 10, cache: { read: 70, write: 50 } }
const answer = { id: 'm', role: 'assistant', modelID: 'model', providerID: 'p', tokens }
const model = {
  key: 'p/model',
  limit: { context: 1000, output: 64 },
  cost: { input: 2, output: 5, cache: { read: 1, write: 3 } },
}
function fixture() {
  return {
    models: [model],
    session: [{ id: 'a' }],
    loaded: { a: true },
    part: {},
    message: { a: [answer] },
  }
}
test('last measured context survives a pending reply, cost uses historical model rates', () => {
  const d = fixture()
  d.message.a.push({ ...answer, tokens: { total: 0 }, cost: 0 })
  const u = contextUsage(d, 'a', { limit: { context: 500 } })
  assert.equal(u.tokens.total, 250)
  assert.equal(u.percent, 50)
  const price = sessionCost(d, 'a')
  assert.equal(price.cost, 570 / 1e6)
  assert.equal(price.estimated, true)
  d.message.a.push({ ...answer, summary: true })
  assert.equal(contextUsage(d, 'a').compacted, true)
  assert.equal(contextUsage(d, 'a').percent, null)
})
test('the ring respects revert and compaction without reading prices or child messages', () => {
  const d = fixture()
  d.session.push({ id: 'b', parentID: 'a' })
  Object.defineProperty(d.message, 'b', {
    get() {
      throw Error('unexpected child lookup')
    },
  })
  d.message.a.push({ ...answer, id: 'next', tokens: { total: 960 } })
  assert.equal(contextUsage(d, 'a').percent, 96)
  d.session[0].revert = { messageID: 'next' }
  assert.equal(contextUsage(d, 'a').percent, 25)
  d.part.m = [{ type: 'compaction' }]
  assert.equal(contextUsage(d, 'a', model).percent, null)
  assert.equal(contextUsage(d, '', model).outputLimit, 64)
})
test('server totals take precedence and nested session costs are counted only once', () => {
  const d = fixture()
  d.session = [
    { id: 'a', cost: 1, parentID: 'c' },
    { id: 'b', parentID: 'a', cost: 2 },
    { id: 'c', parentID: 'b', cost: 3 },
  ]
  const u = sessionCost(d, 'a')
  assert.equal(u.cost, 6)
  assert.equal(u.children, 2)
  assert.equal(u.estimated, false)
  assert.equal(contextUsage(d, 'a').percent, 25)
  delete d.session[1].cost
  assert.equal(sessionCost(d, 'a').partial, true)
})
test('unknown data stays unknown and tiered pricing follows the input plus cache count', () => {
  const d = fixture()
  d.models = []
  assert.equal(sessionCost(d, 'a').cost, null)
  assert.equal(contextUsage(d, 'a').percent, null)
  d.session[0].cost = 0
  d.message.a = [{ ...answer, cost: 0 }]
  assert.equal(sessionCost(d, 'a').cost, null)
  d.models = [
    {
      ...model,
      cost: {
        ...model.cost,
        tiers: [
          {
            tier: { type: 'context', size: 200 },
            input: 1,
            output: 1,
            cache: { read: 1, write: 1 },
          },
        ],
      },
    },
  ]
  assert.equal(sessionCost(d, 'a').cost, 250 / 1e6)
  assert.equal(sessionCost(d, '').cost, null)
})
