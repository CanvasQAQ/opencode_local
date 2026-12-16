const test = require('node:test')
const assert = require('node:assert/strict')
const { usageFor } = require('../renderer/usage.mjs')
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
  const u = usageFor(d, 'a', { limit: { context: 500 } })
  assert.equal(u.tokens.total, 250)
  assert.equal(u.percent, 50)
  assert.equal(u.cost, 570 / 1e6)
  assert.equal(u.estimated, true)
  d.message.a.push({ ...answer, summary: true })
  assert.equal(usageFor(d, 'a').compacted, true)
  assert.equal(usageFor(d, 'a').percent, null)
})
test('server totals take precedence and nested session costs are counted only once', () => {
  const d = fixture()
  d.session = [
    { id: 'a', cost: 1, parentID: 'c' },
    { id: 'b', parentID: 'a', cost: 2 },
    { id: 'c', parentID: 'b', cost: 3 },
  ]
  const u = usageFor(d, 'a')
  assert.equal(u.cost, 6)
  assert.equal(u.children, 2)
  assert.equal(u.estimated, false)
  assert.equal(u.percent, 25)
  delete d.session[1].cost
  assert.equal(usageFor(d, 'a').partial, true)
})
test('unknown data stays unknown and tiered pricing follows the input plus cache count', () => {
  const d = fixture()
  d.models = []
  assert.equal(usageFor(d, 'a').cost, null)
  assert.equal(usageFor(d, 'a').percent, null)
  d.session[0].cost = 0
  d.message.a = [{ ...answer, cost: 0 }]
  assert.equal(usageFor(d, 'a').cost, null)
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
  assert.equal(usageFor(d, 'a').cost, 250 / 1e6)
  assert.equal(usageFor(d, '').cost, null)
})
