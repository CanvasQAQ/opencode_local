'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const test = require('node:test')
const { randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { createStore } = require('../desktop/store.cjs')
const { createLocalCache } = require('../desktop/local-cache.cjs')
const { textRecord, createLocalHistory } = require('../renderer/local-history.mjs')

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-history-test-'))
  const store = createStore(dir)
  const routes = new Map()
  function create(host) {
    const profile = store.prepare({ host, port: 4096 }).profile
    store.remember(profile)
    store.workspace(profile.id, { directory: '/demo', projects: ['/demo', '/other'] })
    routes.set(profile.id, host)
    return { id: profile.id, route: host, directory: '/demo', sessionID: 'shared' }
  }
  const a = create('a.example'),
    b = create('b.example')
  const connections = {
    requireHost({ id, route }) {
      if (routes.get(id) !== route) throw Error('stale')
    },
  }
  const cache = createLocalCache({ dir, store, connections })
  const file = path.join(dir, 'history-cache', 'history.sqlite')
  t.after(async () => {
    await cache.close()
    fs.rmSync(dir, { force: true, recursive: true, maxRetries: 3 })
  })
  const run = (action, data = {}) => cache.run({ action, ...data })
  const save = (scope, rows, title = 'Demo') => run('save', { ...scope, rows, title })
  return { run, save, cache, file, dir, a, b, store, connections }
}
const row = (i, text = '消息 ' + i) => ({ id: 'm' + i, role: 'assistant', created: i, text })
test('records by default and leaves no database after disabling and restarting', async (t) => {
  const { run, save, cache, file, dir, a, connections } = fixture(t)
  await save(a, [row(1)])
  assert.equal((await run('stats')).limit, 256)
  assert.equal((await run('read', a)).rows[0].text, '消息 1')
  assert.ok(fs.existsSync(file))
  await run('configure', { limit: 0 })
  await cache.close()
  const restarted = createLocalCache({ dir, store: createStore(dir), connections })
  try {
    await restarted.run({ action: 'save', ...a, rows: [row(2)] })
    assert.equal((await restarted.run({ action: 'stats' })).limit, 0)
    for (const suffix of ['', '-wal', '-shm']) assert.ok(!fs.existsSync(file + suffix))
  } finally {
    await restarted.close()
  }
})

test('scoped by host, project, session, and valid connection on write', async (t) => {
  const { run, save, cache, dir, a, b, store } = fixture(t)
  await assert.rejects(run('configure', { limit: 999 }))
  await run('configure', { limit: 64 })
  await assert.rejects(save({ ...a, route: b.route }, [row(2)]), /stale/)
  await assert.rejects(run('read', { ...a, directory: '/unlisted' }))
  await Promise.all([
    save(a, [row(1, '甲')]),
    save(b, [row(1, '乙')]),
    save({ ...a, directory: '/other' }, [row(1, '丙')]),
  ])
  assert.equal((await run('stats')).count, 3)
  await cache.close()
  assert.equal((await run('read', a)).rows[0].text, '甲')
  assert.equal((await run('read', b)).rows[0].text, '乙')
  assert.equal((await run('search', { term: '丙' }))[0].directory, '/other')
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'profiles.json'), 'utf8'), /甲|乙|丙/)
  store.workspace(a.id, { directory: '/demo', projects: ['/demo'] })
  store.forget(b.id)
  await cache.prune()
  assert.equal((await run('stats')).count, 1)
  await run('retain', { ...a, sessions: [{ id: a.sessionID, title: 'Renamed' }] })
  assert.equal((await run('search', { term: 'renamed' })).length, 1)
  await run('retain', { ...a, sessions: [] })
  assert.equal((await run('stats')).count, 0)
})

test('OpenCode catalog retention cannot prune or rename CLI transcripts, but local clear and forget can', async (t) => {
  const { run, save, a } = fixture(t)
  const cursor = { ...a, sessionID: 'cli_cursor_' + randomUUID() }
  await save(a, [row(1)])
  await save(cursor, [row(2)], 'CLI')
  await run('retain', { ...a, sessions: [{ id: cursor.sessionID, title: 'wrong' }] })
  const catalog = await run('list', a)
  assert.equal(catalog.length, 1)
  assert.equal(catalog[0].title, 'CLI')
  await run('retain', { ...a, sessions: [] })
  assert.equal((await run('read', cursor)).rows[0].text, '消息 2')
  await run('forget', cursor)
  assert.deepEqual(await run('list', a), [])
  await save(cursor, [row(3)])
  await run('clear')
  assert.equal((await run('read', cursor)).rows.length, 0)
})

test('batch writes cap history, preserve page order and clear queued records', async (t) => {
  const { run, save, a } = fixture(t)
  await run('configure', { limit: 64 })
  await Promise.all(
    Array.from({ length: 24 }, (_, batch) =>
      save(
        a,
        Array.from({ length: 50 }, (_, i) => row(batch * 50 + i)),
      ),
    ),
  )
  const { rows, more } = await run('read', a)
  assert.ok(more)
  assert.equal(rows.length, 75)
  assert.equal(rows[74].created, 1199)
  const earlier = await run('read', { ...a, before: rows[0] })
  assert.equal(earlier.rows.at(-1).created, rows[0].created - 1)
  assert.equal((await run('search', { term: '消息 0' })).length, 0)
  await save(a, [{ id: 'm1199' }])
  assert.equal((await run('read', a)).rows.at(-1).created, 1198)
  await Promise.all([save(a, [row(1200)]), run('clear')])
  assert.equal((await run('stats')).count, 0)
  await save(a, [row(2)])
  await run('forget', a)
  assert.equal((await run('stats')).count, 0)
})

test('a foreign write lock fails in the worker with a bounded wait while the main loop stays responsive', async (t) => {
  const { run, save, file, a } = fixture(t)
  await run('configure', { limit: 64 })
  await save(a, [row(1)])
  const competing = new DatabaseSync(file)
  let ticks = 0
  const tick = setInterval(() => ticks++, 10)
  try {
    assert.equal(competing.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    competing.exec('BEGIN IMMEDIATE')
    const start = performance.now()
    await assert.rejects(save(a, [row(2)]), /本地记录不可用/)
    const elapsed = performance.now() - start
    assert.ok(elapsed < 2000)
    assert.ok(ticks > 2)
    t.diagnostic('external lock ' + Math.round(elapsed) + ' ms, main loop ticks ' + ticks)
    assert.deepEqual(
      (await run('read', a)).rows.map((item) => item.id),
      ['m1'],
    )
  } finally {
    clearInterval(tick)
    competing.close()
  }
  await save(a, [row(3)])
  assert.deepEqual(
    (await run('read', a)).rows.map((item) => item.id),
    ['m1', 'm3'],
  )
})

test('a corrupt database can be cleared and rebuilt without touching the connection profile', async (t) => {
  const { run, save, cache, file, a, store } = fixture(t)
  await run('configure', { limit: 64 })
  await cache.close()
  fs.writeFileSync(file, 'invalid contents')
  await assert.rejects(run('read', a), /本地记录不可用/)
  await run('clear')
  await save(a, [row(1)])
  assert.equal((await run('read', a)).rows[0].text, '消息 1')
  assert.equal(store.read().profiles.length, 2)
})

test('disk records never serialize live tools, synthetic context, reasoning, drafts, attachments or unfinished replies', async () => {
  const calls = []
  const d = {
    session: [{ id: 's', title: 'title' }],
    coverage: new Map([['s', {}]]),
    visited: new Set(['s']),
    temporary: new Set(),
    message: {
      s: [
        { id: 'user', role: 'user' },
        { id: 'step', role: 'assistant', finish: 'tool-calls', time: { completed: 1 } },
        { id: 'pending', role: 'assistant', time: {} },
        { id: 'answer', role: 'assistant', time: { completed: 3 } },
      ],
    },
    part: {
      user: [
        { type: 'text', text: 'public' },
        ...['file', 'tool', 'reasoning'].map((type) => ({ type, text: 'private' })),
        { type: 'text', text: 'private', ignored: true },
        { type: 'text', text: 'private', synthetic: true },
      ],
      step: [
        { type: 'text', text: 'private progress' },
        { type: 'tool', tool: 'read' },
      ],
      pending: [{ type: 'text', text: 'private' }],
      answer: [
        { type: 'text', text: '<thi' },
        { type: 'text', text: 'nk>private reasoning</think>ok' },
      ],
    },
  }
  assert.equal(textRecord(d, d.message.s[0]), 'public')
  const project = {
    directory: '/work',
    api: { route: 'r' },
    d,
    host: {
      id: 'host',
      status: { route: 'r' },
      drafts: { s: 'private' },
      desk: { cacheLimit: 64, desktop: { cache: async (data) => calls.push(data) } },
    },
  }
  const disk = createLocalHistory(project)
  disk.snapshot('s')
  disk.flush()
  assert.doesNotMatch(JSON.stringify(calls), /private/)
  assert.equal(calls[0].rows.at(-1).text, 'ok')
  assert.deepEqual(
    calls[0].rows.map((r) => r.id),
    ['user', 'answer'],
  )
  d.session[0].revert = { messageID: 'answer' }
  disk.snapshot('s')
  disk.flush()
  assert.equal(calls.length, 1)
})

test('handoff and cache keep user literals and plan prefixes but omit folded CLI notes', () => {
  const text = (text) => ({ type: 'text', text })
  const d = {
    part: {
      prompt: [text('<think>用户示例</think>')],
      reply: [
        text('我先检查'),
        { type: 'tool', tool: 'read', state: { status: 'completed' } },
        text('<think>检查过程</think>已完成'),
      ],
    },
  }
  const reply = { id: 'reply', role: 'assistant', time: { completed: 5 }, cli: {} }
  const before = structuredClone(d)
  assert.equal(textRecord(d, { id: 'prompt', role: 'user' }), '<think>用户示例</think>')
  assert.equal(textRecord(d, reply), '已完成')
  assert.deepEqual(d, before)
  const { createCliTurn } = require('../renderer/cli-turn.mjs')
  const plan = createCliTurn({ mode: 'plan' })
  plan.receive(text('先看项目。'))
  plan.receive({ type: 'tool', name: 'read', id: 'r', status: 'completed' })
  plan.receive(text('再检查配置。'))
  plan.receive({ type: 'tool', name: 'createPlan', id: 'p', status: 'completed' })
  plan.receive(text('## 计划'))
  const answer = '先看项目。\n再检查配置。\n\n## 计划'
  plan.finish(answer)
  d.part.reply = plan.parts
  reply.cli = plan.info
  assert.equal(textRecord(d, reply), answer)
  d.part.reply = [text('<think>检查过程</think>' + '长'.repeat(17000))]
  assert.equal(textRecord(d, reply), '长'.repeat(16384))
})

test('the offline catalog includes unopened sessions and children even without any cached text', async (t) => {
  const { run, save, a, b, cache } = fixture(t)
  const parent = { id: a.sessionID, title: '新名称', updated: 10 }
  const child = { id: 'child', parentID: a.sessionID, title: '子任务', updated: 5 }
  await save(a, [row(1)], '旧名称')
  assert.equal((await run('list', a))[0].title, '旧名称')
  await run('retain', { ...a, sessions: [parent, child] })
  await cache.close()
  assert.deepEqual(
    (await run('list', a)).map((s) => [s.title, s.parentID]),
    [
      ['新名称', null],
      ['子任务', a.sessionID],
    ],
  )
  assert.deepEqual(await run('list', b), [])
  await run('forget', a)
  assert.equal((await run('read', a)).rows.length, 0)
  assert.equal((await run('list', a)).length, 2)
  await save(a, [row(2)])
  await run('retain', { ...a, sessions: [{ ...parent, reverted: true }] })
  assert.equal((await run('read', a)).rows.length, 0)
  assert.equal((await run('list', a)).length, 1)
  await run('retain', { ...a, sessions: [] })
  assert.deepEqual(await run('list', a), [])
})

test('offline drafts are text only, scoped by host, path and new or existing session, and never indexed as sent messages', async (t) => {
  const { run, cache, a, b, store } = fixture(t)
  const newChat = { ...a, sessionID: '' }
  const other = { ...a, directory: '/other' }
  for (const [scope, text] of [
    [a, '原草稿'],
    [b, '乙'],
    [newChat, '新会话'],
    [other, '另一个项目'],
  ]) {
    await run('draft', { ...scope, route: undefined, text, files: ['secret'], queue: ['private'] })
  }
  await assert.rejects(run('draft', { ...a, sessionID: 'bad/id', text: 'do not store' }))
  await assert.rejects(run('draft', { ...a, text: { prompt: 'invalid' } }))
  await assert.rejects(run('draft', { ...a, directory: '/unknown', text: 'invalid' }))
  await run('draft', { ...a, text: '最后输入' })
  await cache.close()
  assert.deepEqual(await run('drafts', a), [
    { id: '', text: '新会话' },
    { id: a.sessionID, text: '最后输入' },
  ])
  assert.deepEqual(await run('search', { term: '最后输入' }), [])
  assert.deepEqual(await run('drafts', b), [{ id: b.sessionID, text: '乙' }])
  assert.equal((await run('drafts', other))[0].text, '另一个项目')
  await run('draft', { ...newChat, text: '' })
  assert.equal((await run('drafts', a)).length, 1)
  store.workspace(a.id, { projects: ['/demo'], directory: '/demo' })
  await cache.prune()
  store.workspace(a.id, { projects: ['/demo', '/other'], directory: '/demo' })
  assert.deepEqual(await run('drafts', other), [])
  await run('clear')
  assert.deepEqual(await run('drafts', b), [])
})

test('delayed cache reads cannot overwrite new typing or a draft already submitted during startup', async () => {
  let finish
  const pending = new Promise((resolve) => {
    finish = resolve
  })
  const d = { drafted: new Set(), preview: new Map() }
  const host = {
    id: 'a',
    drafts: {},
    status: {},
    desk: {
      cacheLimit: 64,
      changed() {},
      desktop: {
        cache: async (data) => {
          if (data.action === 'drafts') return pending
          if (data.action === 'draft') return { saved: true }
          return []
        },
      },
    },
  }
  const disk = createLocalHistory({ host, directory: '/demo', d, api: {}, update() {} })
  const restore = disk.list()
  host.drafts['/demo\0shared'] = { text: '当前输入' }
  disk.draft('shared', '当前输入')
  disk.draft('', '')
  finish([
    { id: 'shared', text: '过时的输入' },
    { id: '', text: '已经提交' },
  ])
  await restore
  assert.equal(host.drafts['/demo\0shared'].text, '当前输入')
  assert.equal(host.drafts['/demo\0'], undefined)
  assert.equal(disk.isSaved('shared', '当前输入'), true)
})
