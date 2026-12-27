const test = require('node:test')
const assert = require('node:assert/strict')
const {
  requestTurn,
  retryCleanup,
  isTemporary,
  readSnapshot,
  deliveryParts,
  readRecord,
} = require('../renderer/consultation-api.mjs')

const directory = '/work/project'
const target = { id: 'ses_target', directory, title: '项目文档' }
const source = { id: 'ses_source', directory }
const options = {
  directory,
  profileID: 'local-fixture',
  knownIDs: new Set([source.id, target.id]),
  snapshot: { text: '上下文' },
  prompt: '问题',
  signal: AbortSignal.timeout(30000),
}

function fixture() {
  const calls = []
  const session = { id: 'ses_tmp', directory }
  const api = async (path, { method = 'GET', body } = {}) => {
    calls.push({ method, path, body })
    if (path === '/session') return Object.assign(session, body)
    if (path.endsWith('/children')) return []
    if (method === 'PATCH') return Object.assign(session, body)
    if (method === 'DELETE') return true
    if (path.endsWith('/message')) return { info: {} }
    return session
  }
  return { calls, session, api }
}

test('new consultations use Align and temporary sessions from OpenCode Local stay hidden', async () => {
  const { api, session } = fixture()
  await requestTurn({ ...options, api })
  assert.match(session.title, /^Align · 临时询问 · [0-9a-f-]{36}$/)
  assert.ok(isTemporary(session))
  const legacy = { ...session, title: session.title.replace(/^Align/, 'OpenCode Local') }
  assert.ok(isTemporary(legacy))
  assert.ok(!isTemporary({ title: 'Align · 临时询问 · 项目文档' }))
  assert.ok(!isTemporary({ title: legacy.title + ' 副本' }))
})

test('a wrong create response never grants write, abort or delete access to an existing session', async () => {
  for (const bad of [
    source,
    target,
    { id: 'ses_../oops' },
    { directory: '/different' },
    { parentID: source.id },
  ]) {
    const { api, session, calls } = fixture()
    Object.assign(session, bad)
    await assert.rejects(requestTurn({ ...options, api }), /归属/)
    assert.equal(calls.length, 1)
  }
})

test('the persisted session must confirm wildcard deny and private archive before receiving text', async () => {
  for (const mismatch of [
    { permission: [] },
    {
      permission: [
        { permission: '*', pattern: '*', action: 'deny' },
        { permission: 'bash', pattern: '*', action: 'allow' },
      ],
    },
    { share: { url: 'https://example.invalid' } },
    { time: {} },
  ]) {
    const f = fixture()
    const api = async (path, init) => {
      const result = await f.api(path, init)
      return init?.method === 'PATCH' ? { ...result, ...mismatch } : result
    }
    await assert.rejects(requestTurn({ ...options, api }), /归档|只读/)
    assert.ok(isTemporary(f.session))
    assert.ok(!f.calls.some((call) => call.path.endsWith('/message')))
    assert.equal(f.calls.at(-1).method, 'DELETE')
  }
})

test('late create is removed without a prompt, cleanup retries only for the verified owner', async () => {
  const controller = new AbortController()
  const f = fixture()
  const api = async (path, init) => {
    const result = await f.api(path, init)
    if (path === '/session') controller.abort()
    if (init?.method === 'DELETE') throw Error('offline')
    return result
  }
  const warnings = []
  const report = (text) => warnings.push(text)
  await assert.rejects(requestTurn({ ...options, api, signal: controller.signal, report }), {
    name: 'AbortError',
  })
  assert.equal(warnings.length, 1)
  assert.ok(!f.calls.some((call) => call.path.endsWith('/message')))
  const count = f.calls.length
  await retryCleanup('other-profile', directory, report)
  await retryCleanup(options.profileID, '/other', report)
  await assert.rejects(requestTurn({ ...options, api }), /尚未清理/)
  assert.equal(f.calls.length, count)
  f.session.title = '改名'
  await retryCleanup(options.profileID, directory, report)
  assert.equal(f.calls.at(-1).method, 'GET')
  assert.equal(warnings.length, 2)
})

test('failed cleanup cannot delete a temporary session with children', async () => {
  const f = fixture()
  const api = async (path, init) => (path.endsWith('/children') ? [source] : f.api(path, init))
  await requestTurn({ ...options, profileID: 'different-profile', api })
  assert.equal(f.calls.filter((r) => r.method === 'DELETE').length, 0)
})

function row(index, text) {
  const id = 'msg_' + index
  return {
    info: { id, sessionID: target.id, role: 'user', time: { created: index } },
    parts: [{ type: 'text', id: 'prt_' + index, text, sessionID: target.id, messageID: id }],
  }
}

test('snapshot reads older evidence with and without cursor support, refuses foreign or archived rows', async () => {
  const all = Array.from({ length: 180 }, (_, i) =>
    row(i, i === 0 ? '订单规则有效期为七天' : '无关文字'.repeat(200)),
  )
  for (const legacy of [true, false]) {
    const api = async (path, { onCursor }) => {
      if (!onCursor) return path === '/session/status' ? {} : target
      const params = new URL('http://fixture' + path).searchParams
      const end = Number(params.get('before')) || all.length
      const start = Math.max(0, end - Number(params.get('limit')))
      if (!legacy && start) onCursor(String(start))
      return all.slice(start, end)
    }
    const result = await readSnapshot(api, target, options.signal, '订单规则有效期？')
    assert.match(result.text, /七天/)
  }
  await assert.rejects(
    readSnapshot(async () => ({ ...target, time: { archived: 1 } }), target, options.signal),
    /会话/,
  )
  await assert.rejects(
    readSnapshot(
      async (path, { onCursor }) =>
        onCursor ? [{ info: { ...row(1).info, sessionID: source.id }, parts: [] }] : target,
      target,
      options.signal,
    ),
    /消息/,
  )
})

test('a previous receipt restores the record, while an attachment-only task cannot use older instructions', async () => {
  const rounds = [{ question: '多久？', answer: '七天。' }]
  const receipt = deliveryParts({ rounds }, '目标')
  assert.deepEqual(readRecord(receipt), { rounds, title: '目标' })
  const history = [row(1, '原任务'), { ...row(2), parts: receipt }]
  const api = async (path, { onCursor }) => (onCursor ? history : target)
  assert.equal((await readSnapshot(api, target, options.signal)).task, '原任务')
  history.push({ ...row(3), parts: [{ type: 'file', url: 'file:///private' }] })
  assert.equal((await readSnapshot(api, target, options.signal)).task, '')
})
