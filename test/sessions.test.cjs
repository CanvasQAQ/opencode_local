const test = require('node:test')
const assert = require('node:assert/strict')
const {
  hostName,
  sessionQuery,
  mentionAt,
  referenceHint,
  sessionFamily,
  sessionTree,
  sessionTime,
  visibleRoots,
} = require('../renderer/sessions.mjs')

test('host names only need service ports to distinguish identical SSH accounts', () => {
  const desk = { hosts: new Map() }
  const a = { desk, profile: { host: 'dev', user: 'me', sshPort: 22, port: 4096 } }
  const b = { desk, profile: { ...a.profile, port: 4097 } }
  desk.hosts.set('a', a)
  assert.equal(hostName(a), 'me@dev:22')
  desk.hosts.set('b', b)
  assert.equal(hostName(a), 'me@dev:22 · 4096')
  assert.equal(hostName(b), 'me@dev:22 · 4097')
  b.profile.user = 'unrelated'
  assert.equal(hostName(a), 'me@dev:22')
})

test('cross-host search combines SSH host and project path with a session title or ID', () => {
  const query = (value) => sessionQuery(value, 'me@Work.example:22 · 4097', '/work/project/app')
  assert.equal(query('app work.example 4097'), '')
  assert.equal(query(' WORK.EXAMPLE    app 登录  '), '登录')
  assert.equal(query('4097 ses_A'), 'ses_A')
  assert.equal(query('me@work /project/app Release notes'), 'Release notes')
  assert.equal(query('other.example 登录'), 'other.example 登录')
})

test('deletion checks all known descendants regardless of list order, filters or cycles', () => {
  const sessions = [
    { id: 'nested', parentID: 'child' },
    { id: 'unrelated' },
    { id: 'parent', parentID: 'nested' },
    { id: 'child', parentID: 'parent', time: { archived: 1 } },
  ]
  assert.deepEqual(sessionFamily(sessions, 'parent'), new Set(['parent', 'child', 'nested']))
})

test('mentions work at a Chinese caret, with full-width @, and ignore mail', () => {
  assert.deepEqual(mentionAt('参考@方案，继续', 5), { start: 2, end: 5, query: '方案' })
  assert.equal(mentionAt('请看＠', 3).query, '')
  assert.equal(mentionAt('foo@bar.org', 11), null)
  assert.equal(mentionAt('@docs/x.md ', 11), null)
  assert.equal(mentionAt('@/work/shared/test.md', 21).query, '/work/shared/test.md')
})

test('lookup directions only reference exact known IDs, never title, history or current session', () => {
  const sessions = [
    { id: 'ses_A1', title: 'SECRET', parts: ['SECRET'] },
    { id: 'ses_B2' },
    { id: 'ses_C3' },
  ]
  const hint = referenceHint(
    '请查ses_A1、ses_A1 和 ses_C3，还有 ses_B2、ses_else',
    sessions,
    'ses_B2',
    4041,
  )
  assert.equal(hint.synthetic, true)
  assert.equal(hint.text.match(/ses_A1/g).length, 1)
  assert.match(hint.text, /ses_C3/)
  assert.match(hint.text, /127\.0\.0\.1:4041\/session\//)
  assert.doesNotMatch(hint.text, /SECRET|ses_B2|ses_else/)
  for (const text of ['ses_A12', 'ses_a1', 'ses_B2', 'ses_missing', 'testses_A1', 'hello']) {
    assert.equal(referenceHint(text, sessions, 'ses_B2', 4096), null)
  }
  assert.equal(referenceHint('ses_A1', sessions, '', 70000), null)
})

test('search retains ancestors, rolls up activity, handles orphans and separate archives', () => {
  const data = {
    session: [
      { id: 'ses_one' },
      { id: 'ses_two', parentID: 'ses_one' },
      { id: 'ses_three', parentID: 'ses_two', title: '审查' },
      { id: 'ses_archived', parentID: 'ses_one', time: { archived: 1 } },
      { id: 'ses_orphan', parentID: 'missing' },
    ],
    permission: { ses_three: [{}] },
    question: {},
    session_status: { ses_two: { type: 'busy' } },
  }
  const roots = sessionTree(data, false, '')
  assert.deepEqual(
    roots.map((n) => n.session.id),
    ['ses_one', 'ses_orphan'],
  )
  assert.ok(roots[0].childRunning && roots[0].childWaiting)
  for (const query of ['审查', 'ses_THREE']) {
    const result = sessionTree(data, false, query)
    assert.equal(result.length, 1)
    assert.equal(result[0].children[0].children[0].session.id, 'ses_three')
  }
  assert.equal(sessionTree(data, true, '')[0].session.id, 'ses_archived')
  data.session[0].parentID = 'ses_three'
  assert.equal(sessionTree(data, false, '').length, 2)
})

test('recent conversations never displace selected, opened or actionable branches', () => {
  const data = {
    session: [
      ...Array.from({ length: 17 }, (_, i) => ({ id: 's' + i, time: { updated: 50 - i } })),
      { id: 'opened-child', parentID: 's6' },
      { id: 'draft', parentID: 's7' },
      { id: 'unread', parentID: 'draft' },
      { id: 'failed', parentID: 's8' },
      { id: 'waiting', parentID: 's9', title: '需要确认' },
      { id: 'archived', time: { archived: 1, updated: 200 } },
    ],
    permission: { waiting: [{}] },
    question: { s10: [{}] },
    awaitingStatus: new Map([['s11', true]]),
    session_status: { s12: { type: 'retry' } },
    drafted: new Set(['draft']),
    failed: new Set(['failed']),
    unread: new Set(['unread']),
  }
  const roots = sessionTree(data, false, '', { current: 's5' })
  const visible = visibleRoots(roots, new Set(['s6']), 5)
  assert.deepEqual(
    visible.map((n) => n.session.id),
    data.session.slice(0, 13).map((s) => s.id),
  )
  assert.ok(roots[7].childDrafted && roots[7].childUnread)
  assert.ok(roots[8].childFailed)
  assert.ok(roots[9].childWaiting)
  // A parent that lost its last child no longer has a toggle to unpin it.
  assert.deepEqual(visibleRoots(roots, new Set(['s6', 's14']), 5), visible)
  assert.equal(visibleRoots(roots, new Set(['s6']), 5, 1).length, visible.length + 1)
  assert.deepEqual(visibleRoots(roots, new Set(), 20), roots)
  const filtered = sessionTree(data, false, '需要确认', { filter: 'waiting' })
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0].session.id, 's9')
  assert.equal(filtered[0].matches, false)
  assert.equal(filtered[0].children[0].matches, true)
  assert.deepEqual(sessionTree(data, false, '需要确认', { filter: 'running' }), [])
  assert.deepEqual(
    sessionTree(data, false, '', { filter: 'running' }).map((n) => n.session.id),
    ['s11', 's12'],
  )
  data.session.push({ id: 'active', parentID: 's13' })
  const selected = visibleRoots(sessionTree(data, false, '', { current: 'active' }), new Set(), 3)
  assert.equal(selected.at(-1).session.id, 's13')
  assert.ok(selected.at(-1).childSelected)
})

test('recent rows adapt to available space and never hide a single row behind a button', () => {
  const data = {
    session: Array.from({ length: 18 }, (_, i) => ({ id: 's' + i, time: { created: i + 1 } })),
    permission: {},
    question: {},
    session_status: {},
  }
  data.session[0].time.updated = 20
  const rows = sessionTree(data, false, '')
  assert.deepEqual(
    rows.slice(0, 2).map((n) => n.session.id),
    ['s0', 's17'],
  )
  for (const limit of [3, 8, 13, 16]) {
    assert.deepEqual(visibleRoots(rows, new Set(), limit), rows.slice(0, limit))
  }
  assert.deepEqual(visibleRoots(rows, new Set(), 17), rows)
  assert.deepEqual(visibleRoots(rows, new Set(), 3, 30), rows)
})

test('last activity shows elapsed time even across midnight, with no absolute dates', () => {
  const now = new Date(2026, 0, 1, 0, 1).getTime()
  const ago = (minutes) => sessionTime(now - minutes * 60000, now)
  assert.equal(ago(-2), '刚刚')
  assert.equal(ago(0.99), '刚刚')
  assert.equal(ago(1), '1分钟前')
  assert.equal(ago(15), '15分钟前')
  assert.equal(ago(59), '59分钟前')
  assert.equal(ago(60), '1小时前')
  assert.equal(ago(1439), '23小时前')
  assert.equal(ago(1440), '1天前')
  assert.equal(ago(1440 * 7), '1周前')
  assert.equal(ago(1440 * 30), '1个月前')
  assert.equal(ago(1440 * 740), '2年前')
  for (const invalid of [undefined, null, 0, NaN, Infinity, 1e20, 'unknown'])
    assert.equal(sessionTime(invalid, now), '')
})

test('a remote reader can follow the supplied URL and cursor to find an older text snippet', async (t) => {
  const { startFixture } = require('./fixture.cjs')
  const server = await startFixture()
  t.after(() => server.close())
  const hint = referenceHint(
    '请在 ses_demo 查找你好',
    [{ id: 'ses_demo' }],
    '',
    Number(new URL(server.origin).port),
  )
  const url = new URL(hint.text.match(/http:\/\/[^\s]+/)[0])
  assert.equal(url.origin, server.origin)
  assert.equal(url.pathname, '/session/ses_demo/message')
  url.searchParams.set('directory', '/work/demo')
  const first = await fetch(url)
  assert.ok(first.ok)
  assert.doesNotMatch(await first.text(), /你好/)
  const before = first.headers.get('x-next-cursor')
  assert.ok(before)
  url.searchParams.set('before', before)
  const rows = await (await fetch(url)).json()
  const hits = rows
    .flatMap((row) => row.parts)
    .filter((p) => p.type === 'text' && !p.synthetic && !p.ignored && p.text.includes('你好'))
    .map((p) => p.text)
  assert.deepEqual(hits, ['你好'])
})
