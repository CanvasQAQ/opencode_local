'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const workerSource = require('../desktop/plugin-worker.cjs')

const plugin = { permissions: [], commands: [{ id: 'details' }] }
const item = { id: 'status', title: '进度', location: 'sidebar.footer', icon: { type: 'spinner' } }
const button = { type: 'button', title: '详情', command: 'details' }
const shapes = [
  { type: 'line', x1: 0, y1: 2, x2: 24, y2: 12 },
  { type: 'circle', cx: 12, cy: 12, r: 6, filled: true, color: 'success' },
  { type: 'rect', x: 1, y: 3, width: 4, height: 6 },
  {
    type: 'polyline',
    points: [
      [1, 2],
      [3, 4],
    ],
  },
]

async function setup() {
  const { request } = await import('../renderer/plugin-api.mjs')
  const { statusRequest } = await import('../renderer/plugin-status.mjs')
  const store = new Map()
  const host = { status: (method, args) => statusRequest(plugin, store, method, args) }
  function call(method, ...args) {
    return request(plugin, host, method, args, () => assert.fail('status consumed a user gesture'))
  }
  return { store, call, update: (patch) => call('status.update', item.id, patch) }
}

test('status items project all supported icons, preserve untouched fields and clear interactions', async () => {
  const { call, store, update } = await setup()
  const content = [
    { type: 'text', text: '第一行\n第二行' },
    { type: 'row', label: '阶段', value: '完成' },
    { type: 'progress', value: 1, max: 2 },
    { type: 'divider' },
    { type: 'chart', values: [-1, 0, 1] },
  ]
  const tooltip = { title: '状态', text: '数据', content }
  const onClick = { type: 'popover', content: [...content, button] }
  call('status.create', { ...item, tooltip, onClick })
  for (const icon of [
    { type: 'icon', name: 'star', color: 'muted', badge: '99+' },
    ...['ring', 'bar', 'segments'].map((type) => ({ type, value: 0.5, max: 1 })),
    ...['bars', 'sparkline'].map((type) => ({ type, values: [-1e12, 0, 1e12] })),
    { type: 'text', text: '1234' },
    { type: 'vector', shapes },
  ]) {
    update({ icon })
    assert.deepEqual(store.get(item.id), { ...item, icon, tooltip, onClick })
  }
  update({ tooltip: '信息\r\n说明', onClick: { type: 'command', command: 'details' } })
  assert.equal(store.get(item.id).tooltip, '信息\n说明')
  update({ title: ' 新名称 ', icon: item.icon, tooltip: null, onClick: null })
  assert.deepEqual(store.get(item.id), { ...item, title: '新名称' })
})

test('hand-written status RPCs cannot insert markup, invoke foreign commands or partially apply bad patches', async () => {
  const { call, store, update } = await setup()
  for (const invalid of [{ id: 'constructor' }, { id: '1' }, { location: 'page' }, { icon: null }])
    assert.throws(() => call('status.create', { ...item, ...invalid }))
  call('status.create', item)
  for (const patch of [
    null,
    [],
    'title',
    { id: 'other' },
    { location: item.location },
    { title: ' ' },
    { title: 'a\nb' },
    { title: 'a\u202eb' },
    { title: '长'.repeat(81) },
    { tooltip: '长'.repeat(1001) },
    { tooltip: {} },
    { tooltip: { html: '<img>' } },
    { tooltip: { content: [button] } },
    { tooltip: { content: [{ type: 'html' }] } },
    { tooltip: { content: [{ type: 'chart', values: Array(3) }] } },
    { onClick: { type: 'command', command: 'other' } },
    { onClick: { type: 'popover', content: [{ ...button, command: 'other' }] } },
    { onClick: { type: 'popover', content: Array(21).fill(button) } },
    ...[
      { type: 'icon', name: '/file' },
      { type: 'text', text: '12345' },
      { type: 'spinner', color: 'red' },
      { type: 'spinner', badge: 'wide' },
      { type: 'ring', value: 0, max: 0 },
      { type: 'bar', value: 2, max: 1 },
      { type: 'segments', value: -1, max: 5 },
      { type: 'ring', value: 1, max: Infinity },
      { type: 'bars', values: [NaN] },
      { type: 'sparkline', values: Array(65).fill(0) },
      { type: 'vector', shapes: Array(17).fill(shapes[0]) },
      { type: 'vector', shapes: [{ ...shapes[0], x1: 25 }] },
      { type: 'vector', shapes: [{ ...shapes[1], r: 0 }] },
      { type: 'vector', shapes: [{ ...shapes[2], style: 'url()' }] },
      { type: 'vector', shapes: [{ type: 'polyline', points: [[0, 1], [2]] }] },
    ].map((icon) => ({ title: '替换', icon })),
  ])
    assert.throws(() => update(patch))
  assert.deepEqual(store.get(item.id), item)
  assert.throws(() => call('status.dispose', item.id, 'extra'))
  assert.throws(() => call('status.unknown', item.id))
})

test('status IDs, removals and the eight item limit are per worker', async () => {
  const { call, store, update } = await setup()
  const other = await setup()
  call('status.create', item)
  other.call('status.create', item)
  assert.throws(() => call('status.create', item), /重复/)
  for (let i = 1; i < 8; i++) call('status.create', { ...item, id: 's' + i })
  assert.throws(() => call('status.create', { ...item, id: 's8' }), /8/)
  call('status.dispose', item.id)
  assert.throws(() => update({ title: '过期' }), /不存在/)
  assert.equal(store.size, 7)
  assert.deepEqual(other.store.get(item.id), item)
  call('status.create', item)
})

test('worker handles serialize early updates, survive failed patches and cannot overwrite a duplicate ID', async () => {
  const { call, store } = await setup()
  const self = { navigator: {} }
  const started = Promise.withResolvers()
  function postMessage(message) {
    const { type, id, method, args } = structuredClone(message)
    if (type === 'ready') return started.resolve()
    const data = { type: 'result', id }
    try {
      data.value = call(method, ...args)
    } catch (error) {
      data.error = error.message
    }
    queueMicrotask(() => self.onmessage({ data }))
  }
  vm.runInNewContext(workerSource('function activate(api) { self.status = api.status }'), {
    self,
    postMessage,
  })
  await started.promise
  const handle = self.status.create(item)
  const bad = handle.update({ title: '' })
  const good = handle.update({ title: '已更新' })
  await handle.ready
  await assert.rejects(bad, /文本/)
  await good
  const duplicate = self.status.create(item)
  await assert.rejects(duplicate.ready, /重复/)
  await assert.rejects(duplicate.update({ title: '覆盖' }), /重复/)
  await assert.rejects(duplicate.dispose(), /重复/)
  assert.equal(store.get(item.id).title, '已更新')
  await Promise.all([handle.dispose(), handle.dispose()])
  assert.equal(store.size, 0)
  await assert.rejects(handle.update({ title: '过期' }), /移除/)
})

test('the runtime publishes only after startup, batches updates and drops pending changes on stop', async (t) => {
  const { startWorker, statusSource } = await import('../renderer/plugin-runtime.mjs')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const previous = globalThis.Worker
  const worker = { postMessage: t.mock.fn(), terminate: t.mock.fn() }
  globalThis.Worker = class {
    constructor() {
      return worker
    }
  }
  t.after(() => {
    if (previous === undefined) delete globalThis.Worker
    else globalThis.Worker = previous
  })

  const source = statusSource()
  const digest = 'a'.repeat(64)
  const runtime = startWorker({ ...plugin, digest }, { current: {} }, source)
  let id = 0
  const rpc = (method, ...args) =>
    worker.onmessage({ data: { type: 'request', id: ++id, method, args } })
  await rpc('status.create', item)
  assert.equal(source.items.size, 0)
  await worker.onmessage({ data: { type: 'ready', commands: ['details'] } })
  assert.deepEqual(source.items.get(digest), [item])
  await rpc('status.update', item.id, { title: '第一步' })
  await rpc('status.update', item.id, { title: '第二步' })
  assert.equal(source.version(), 1)
  t.mock.timers.tick(100)
  assert.equal(source.version(), 2)
  assert.equal(source.items.get(digest)[0].title, '第二步')
  await rpc('status.update', item.id, { title: '过期' })
  runtime.stop()
  t.mock.timers.tick(1000)
  assert.equal(worker.terminate.mock.callCount(), 1)
  assert.equal(source.items.size, 0)
})
