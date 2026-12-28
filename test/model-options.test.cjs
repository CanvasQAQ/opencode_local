'use strict'
const assert = require('node:assert/strict')
const test = require('node:test')
const { parseModels } = require('../desktop/cursor-models.cjs')
const { validCursorModel } = require('../desktop/engines.cjs')
const { modelGroups, effortOptions } = require('../renderer/model-options.mjs')

const keys = (groups) => groups.map(({ items }) => items.map(({ model }) => model.key))
const discovery = { valid: validCursorModel }

test('OpenCode groups in catalog order and searches across provider names, IDs and model names', () => {
  const models = [
    { key: 'demo/main', name: 'Preview Plus', providerID: 'demo', providerName: '示例服务' },
    { key: 'local/v2/preview', name: 'Preview', providerID: 'local', providerName: 'Local CLI' },
    { key: 'demo/preview', name: 'Preview', providerID: 'demo', providerName: '示例服务' },
  ]
  const groups = modelGroups(models, '  ')
  assert.deepEqual(
    groups.map((g) => g.provider),
    ['demo', 'local'],
  )
  assert.deepEqual(keys(groups), [['demo/main', 'demo/preview'], ['local/v2/preview']])
  assert.equal(groups[0].items[0].model, models[0])
  assert.deepEqual(keys(modelGroups(models, ' PLUS   示例 ')), [['demo/main']])
  assert.deepEqual(keys(modelGroups(models, 'local v2/preview')), [['local/v2/preview']])
  assert.deepEqual(keys(modelGroups(models, 'preVIEW')), [
    ['local/v2/preview'],
    ['demo/preview', 'demo/main'],
  ])
  assert.deepEqual(modelGroups(models, 'missing'), [])
})

test('exact IDs precede display names and both come before the CLI default row', () => {
  const models = [
    { key: '', name: '跟随 CLI 默认 · Auto', providerID: 'Cursor' },
    { key: 'smart', name: 'Auto', providerID: 'Cursor' },
    { key: 'auto', name: 'Auto (fast)', providerID: 'Cursor' },
  ]
  assert.deepEqual(keys(modelGroups(models, '', discovery)), [['', 'smart', 'auto']])
  assert.deepEqual(keys(modelGroups(models, 'Auto', discovery)), [['auto', 'smart', '']])
  assert.deepEqual(keys(modelGroups(models.slice(0, 2), 'Auto', discovery)), [['smart', '']])
})

test('OpenCode prefers exact model IDs over partial matches across providers', () => {
  const models = [
    { key: 'a/code-lite', id: 'code-lite', name: 'Code', providerID: 'a' },
    { key: 'b/code', id: 'code', name: 'Coder', providerID: 'b' },
    { key: 'a/b/code', id: 'b/code', name: 'Code Pro', providerID: 'a' },
  ]
  assert.equal(keys(modelGroups(models, 'CODE'))[0][0], 'b/code')
  assert.equal(keys(modelGroups(models, 'b/code'))[0][0], 'b/code')
})

test('Cursor shows a single base until the query targets a specific effort', () => {
  const models = parseModels(
    JSON.stringify(['gpt-5.4-low', 'gpt-5.4', 'gpt-5.4-high', 'other', 'other[effort=high]']),
  ).map((model) => ({ ...model, providerID: 'Cursor' }))
  const search = (query) => keys(modelGroups(models, query, discovery))
  assert.deepEqual(search(''), [['gpt-5.4', 'other']])
  assert.deepEqual(search('GPT'), [['gpt-5.4']])
  assert.deepEqual(search('gpt-5.4-low'), [['gpt-5.4-low']])
  assert.deepEqual(search('hiGH'), [['gpt-5.4-high', 'other[effort=high]']])
  assert.deepEqual(search('other[effort=high]'), [['other[effort=high]']])
})

test('manual Cursor IDs retain case, option order and punctuation only when accepted by the CLI', () => {
  const models = [{ key: '', name: '跟随 CLI 默认', providerID: 'Cursor' }]
  const id = 'My-Model[context=1m,effort=high,fast=false]'
  assert.deepEqual(modelGroups(models, ' ' + id + ' ', discovery), [
    { provider: 'Cursor', items: [{ model: { key: id }, name: '使用模型 ID「' + id + '」' }] },
  ])
  assert.deepEqual(modelGroups(models, '--resume=bad', discovery), [])
  assert.deepEqual(modelGroups(models, id, {}), [])
  assert.deepEqual(modelGroups(models, id), [])
})

test('effort options keep default distinct from disabled and preserve provider-specific levels', () => {
  const variants = {
    high: {},
    custom: {},
    none: {},
    minimal: {},
    xhigh: {},
    low: {},
    max: {},
    medium: {},
    constructor: {},
    '': {},
  }
  const options = effortOptions({ variants })
  assert.deepEqual(
    options.map(({ label }) => label),
    ['默认', '关闭', '最低', '低', '中', '高', '极高', '最高', 'custom', 'constructor'],
  )
  assert.deepEqual(
    options.slice(0, 2).map(({ value }) => value),
    ['', 'none'],
  )
  assert.deepEqual(effortOptions({ variants: { high: 'base-high' } }), [
    { value: '', label: '默认' },
    { value: 'high', label: '高' },
  ])
  for (const model of [undefined, {}, { variants: {} }, { variants: { '': {} } }])
    assert.deepEqual(effortOptions(model), [])
})
