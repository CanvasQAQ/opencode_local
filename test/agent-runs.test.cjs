'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { createStore } = require('../desktop/store.cjs')
const { cliEngine } = require('../desktop/engines.cjs')
const { createAgentRuns } = require('../desktop/agent-runs.cjs')
const { command } = require('../desktop/agent-process.cjs')
const { cursorTurn } = require('../desktop/cursor-agent.cjs')

const session = () => 'cli_cursor_' + randomUUID()
const init = (session_id) => ({ type: 'system', subtype: 'init', session_id })
const result = (session_id, result) => ({ type: 'result', subtype: 'success', session_id, result })
const message = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-runs-test-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const store = createStore(folder)
  const connections = new Map()
  function host(name) {
    const { id } = store.remember(store.prepare({ host: name }).profile)
    const route = randomUUID()
    const pending = []
    connections.set(id, {
      route,
      runAgent(request, onLine, signal) {
        return new Promise((exit) => {
          signal.addEventListener('abort', () => exit(null), { once: true })
          pending.push({ ...request, signal, line: (frame) => onLine(JSON.stringify(frame)), exit })
        })
      },
    })
    function select(sessionID = session(), directory = '/demo') {
      store.workspace(id, { directory, projects: ['/demo', '/other'], sessionID })
      return {
        action: 'send',
        text: 'private question',
        fresh: true,
        runID: randomUUID(),
        sessionID,
        id,
        route,
        directory,
      }
    }
    return { id, route, pending, select }
  }
  const cache = { run: async () => {} }
  const runs = createAgentRuns({
    store,
    cache,
    connections: {
      requireHost({ id, route }) {
        const target = connections.get(id)
        if (!target || target.route !== route) throw Error('stale route')
        return target
      },
    },
  })
  const events = []
  const run = (data) => runs.handle(data, (e) => events.push(e))
  return { folder, store, cache, runs, run, events, a: host('a.example'), b: host('b.example') }
}

test('engine IDs are unambiguous and OpenCode IDs keep their original meaning', () => {
  const cli = cliEngine('cli_cursor_new')
  assert.equal(cli.value, 'cursor')
  assert.equal(cliEngine(session()), cli)
  for (const key of [
    undefined,
    '',
    'ses_cursor',
    'cli_opencode_new',
    'cli_cursor',
    'cli_cursor_new_',
    session() + '_a',
    'cli_cursor_../../demo',
  ])
    assert.equal(cliEngine(key), undefined)
})

test('the SSH supervisor is a single line for csh and tcsh', () => {
  assert.doesNotMatch(command, /[\r\n]/)
})

test('Cursor accepts only known events, preserves the final answer once and omits diagnostics and tool content', () => {
  const events = []
  const turn = cursorTurn({
    text: '--continue',
    bind: (id) => events.push(id),
    emit: (event) => events.push(event),
  })
  assert.deepEqual(turn.argv, [
    'cursor-agent',
    '-p',
    '--force',
    '--output-format',
    'stream-json',
    '--stream-partial-output',
    '--',
    '--continue',
  ])
  turn.line('private login banner')
  const frames = [
    { type: 'unrelated', session_id: 'wrong' },
    init('abc'),
    {
      type: 'tool_call',
      subtype: 'started',
      call_id: 't',
      tool_call: { readToolCall: { args: 'private' } },
    },
    {
      type: 'tool_call',
      subtype: 'completed',
      call_id: 't',
      tool_call: { readToolCall: { result: { error: 'private' } } },
    },
    message('hello'),
    message(' world'),
    result('abc', 'hello world'),
  ]
  for (const event of frames) turn.line(JSON.stringify(event))
  assert.deepEqual(events, [
    'abc',
    { type: 'tool', id: 't', name: 'read', status: 'running' },
    { type: 'tool', id: 't', name: 'read', status: 'error' },
    { type: 'text', text: 'hello' },
    { type: 'text', text: ' world' },
  ])
  assert.equal(turn.finish(0), 'hello world')
})

test('an error, missing result, invalid resume or missing ID does not become a successful chat', () => {
  for (const [frames, pattern] of [
    [[init('abc'), message('partial')], /完整/],
    [[message('one'), result(undefined, 'one')], /完整/],
    [[result('abc', '')], /没有返回文本/],
    [[init('abc'), result('other', 'incorrect')], /不匹配/],
    [[init('--force')], /不匹配/],
    [[init('abc'), { ...result('abc', 'incorrect'), is_error: true }], /执行失败/],
    [[{ type: 'error', session_id: 'abc', error: 'private' }], /执行失败/],
  ]) {
    let bindings = 0
    const turn = cursorTurn({ text: 'hello', resume: 'abc', bind: () => bindings++, emit() {} })
    assert.throws(() => {
      for (const frame of frames) turn.line(JSON.stringify(frame))
      turn.finish(0)
    }, pattern)
    if (frames[0].type === 'error') assert.equal(bindings, 0)
  }
})

test('only the main process maps a selected project session to its verified native resume ID', async (t) => {
  const { folder, run, events, store, a, b } = fixture(t)
  const first = a.select()
  await assert.rejects(run({ ...first, sessionID: 'ses_demo' }), /引擎/)
  await assert.rejects(run({ ...first, sessionID: 'cli_cursor_new' }), /引擎/)
  await assert.rejects(run({ ...first, sessionID: session() }), /当前会话/)
  await assert.rejects(run({ ...first, directory: '/other' }), /当前会话/)
  await assert.rejects(run({ ...first, directory: '/foreign' }), /项目/)
  await assert.rejects(run({ ...first, route: b.route }), /stale route/)
  await assert.rejects(run({ ...first, text: 'a\0b' }), /无效/)
  await assert.rejects(run({ ...first, text: '中'.repeat(33000) }), /过长/)
  await assert.rejects(run({ ...first, fresh: false }), /原会话/)
  const firstResult = run({ ...first, argv: ['unexpected'], nativeID: 'untrusted' })
  assert.deepEqual(a.pending[0].argv, [
    'cursor-agent',
    '-p',
    '--force',
    '--output-format',
    'stream-json',
    '--stream-partial-output',
    first.text,
  ])
  const nativeID = randomUUID()
  a.pending[0].line(init(nativeID))
  a.pending[0].line(result(nativeID, 'private answer'))
  a.pending[0].exit(0)
  assert.deepEqual(await firstResult, { text: 'private answer' })
  assert.deepEqual(events, [{ type: 'ready' }])
  assert.equal(createStore(folder).agentLink(first).nativeID, nativeID)
  assert.ok(!JSON.stringify([store.read(), store.agentSessions()]).includes(nativeID))
  assert.doesNotMatch(fs.readFileSync(path.join(folder, 'profiles.json'), 'utf8'), /private/)
  await assert.rejects(run(first), /原会话/)
  const next = run({ ...first, runID: randomUUID(), fresh: false, nativeID: 'untrusted' })
  assert.deepEqual(a.pending[1].argv, [
    ...a.pending[0].argv.slice(0, -1),
    '--resume=' + nativeID,
    first.text,
  ])
  a.pending[1].line(init('incorrect'))
  await assert.rejects(next, /不匹配/)
  assert.equal(store.agentLink(first).nativeID, nativeID)
  const collision = a.select()
  const duplicate = run(collision)
  a.pending[2].line(init(nativeID))
  await assert.rejects(duplicate, /已关联/)
  assert.equal(store.agentLink(collision), undefined)
  await assert.rejects(run({ ...b.select(first.sessionID), fresh: false }), /原会话/)
  await assert.rejects(run({ ...a.select(first.sessionID, '/other'), fresh: false }), /原会话/)
  store.workspace(a.id, { directory: '/other', projects: ['/other'] })
  assert.deepEqual(store.agentSessions(), [])
})

test('Cursor catalog requests are fixed, shared per host and dropped on disconnect', async (t) => {
  const { a, b, run, runs } = fixture(t)
  const data = {
    ...a.select(),
    action: 'models',
    sessionID: 'cli_cursor_new',
    argv: ['unexpected'],
  }
  await assert.rejects(run({ ...data, directory: '/outside' }), /项目/)
  const one = run(data)
  const two = run(data)
  assert.deepEqual(
    a.pending.map((p) => p.argv),
    [
      ['cursor-agent', '--help'],
      ['cursor-agent', '--list-models'],
    ],
  )
  assert.ok(a.pending.every((p) => p.inspect && p.directory === '/demo'))
  a.pending[0].line('--print --output-format --model <name>')
  a.pending[0].exit(0)
  a.pending[1].line({ models: ['auto', { id: 'example', name: '示例' }] })
  a.pending[1].exit(0)
  const info = await one
  assert.deepEqual(await two, info)
  assert.equal(info.partial, false)
  assert.equal(info.models[1].name, '示例')
  assert.deepEqual(await run(data), info)
  assert.equal(a.pending.length, 2)
  const other = run({
    ...data,
    id: b.id,
    route: b.route,
    ...b.select('cli_cursor_new'),
    action: 'models',
  })
  assert.equal(b.pending.length, 2)
  runs.invalidate(b.id)
  await assert.rejects(other, { name: 'AbortError' })
  const chat = a.select()
  const sending = run(chat)
  assert.ok(!a.pending[2].argv.includes('--stream-partial-output'))
  assert.ok(!a.pending[2].inspect)
  a.pending[2].line(init('native'))
  a.pending[2].line(result('native', 'legacy'))
  a.pending[2].exit(0)
  assert.deepEqual(await sending, { text: 'legacy' })
  await assert.rejects(run({ ...chat, fresh: false, mode: 'plan' }), /不支持模式/)
  const refresh = run({ ...data, refresh: true })
  assert.equal(a.pending.length, 5)
  runs.cancelAll()
  await assert.rejects(refresh, { name: 'AbortError' })
})

test('model and mode are validated and restored independently on each native link', async (t) => {
  const { a, run, folder } = fixture(t)
  const chat = a.select()
  await assert.rejects(run({ ...chat, mode: '--continue' }), /模式/)
  await assert.rejects(run({ ...chat, model: '--resume=xyz' }), /模型/)
  const sending = run({ ...chat, mode: 'plan', model: 'my-model[effort=high]' })
  const first = a.pending[0]
  assert.deepEqual(first.argv.slice(-4), [
    '--mode=plan',
    '--model',
    'my-model[effort=high]',
    chat.text,
  ])
  first.line(init('native'))
  first.line(result('native', 'ok'))
  first.exit(0)
  await sending
  const saved = createStore(folder).agentSessions()[0]
  assert.equal(saved.mode, 'plan')
  assert.equal(saved.model, 'my-model[effort=high]')
  const next = run({ ...chat, fresh: false, runID: randomUUID(), mode: 'agent', model: '' })
  const second = a.pending[1]
  assert.deepEqual(second.argv.slice(-2), ['--resume=native', chat.text])
  assert.ok(!second.argv.some((x) => x.startsWith('--mode')))
  second.line(init('native'))
  second.line(result('native', 'done'))
  second.exit(0)
  await next
  assert.equal(createStore(folder).agentSessions()[0].model, undefined)
})

test('stop, project removal and reconnect cancel only matching active CLI turns', async (t) => {
  const { a, b, run, runs, store } = fixture(t)
  const first = a.select()
  const one = run(first)
  await assert.rejects(run(first), /仍在执行/)
  await assert.rejects(run({ ...first, action: 'remove' }), /仍在执行/)
  const two = run(a.select())
  const otherDirectory = run(a.select(session(), '/other'))
  const otherHost = run(b.select(first.sessionID))
  assert.equal(runs.busy, true)
  await run({ ...first, action: 'stop', runID: randomUUID() })
  assert.equal(a.pending[0].signal.aborted, false)
  await run({ ...first, action: 'stop' })
  a.pending[0].line(init('late'))
  assert.deepEqual(await one, { stopped: true })
  assert.equal(store.agentLink(first), undefined)
  runs.invalidate(a.id, a.route, ['/demo'])
  assert.deepEqual(await otherDirectory, { stopped: true })
  assert.equal(a.pending[1].signal.aborted, false)
  runs.invalidate(a.id, randomUUID())
  assert.deepEqual(await two, { stopped: true })
  assert.equal(b.pending[0].signal.aborted, false)
  runs.cancelAll()
  assert.deepEqual(await otherHost, { stopped: true })
  assert.equal(runs.busy, false)
})

test('forgetting a linked chat cannot race another turn and does not remove its link if cache removal fails', async (t) => {
  const { a, run, store, cache } = fixture(t)
  const data = a.select()
  store.agentLink(data, { nativeID: 'abc' })
  let complete
  cache.run = ({ action, sessionID }) => {
    assert.equal(action, 'forget')
    assert.equal(sessionID, data.sessionID)
    return new Promise((resolve, reject) => {
      complete = reject
    })
  }
  const removing = run({ ...data, action: 'remove' })
  await assert.rejects(run({ ...data, fresh: false }), /移除/)
  complete(Error('disk'))
  await assert.rejects(removing, /disk/)
  assert.equal(store.agentLink(data).nativeID, 'abc')
  cache.run = async () => {}
  await run({ ...data, action: 'remove' })
  assert.equal(store.agentLink(data), undefined)
})

test('quick send waits for the help flags but never for the live account catalog', async (t) => {
  const { a, run } = fixture(t)
  const chat = a.select()
  const discovery = run({ ...chat, action: 'models' })
  const send = run(chat)
  assert.equal(a.pending.length, 2)
  a.pending[0].line('--print --output-format --model <name>')
  a.pending[0].exit(0)
  await new Promise(setImmediate)
  const turn = a.pending[2]
  assert.ok(!turn.argv.includes('--stream-partial-output'))
  turn.line(init('fast'))
  turn.line(result('fast', '回复'))
  turn.exit(0)
  assert.deepEqual(await send, { text: '回复' })
  a.pending[1].exit(1)
  assert.deepEqual((await discovery).models, [])
  const probe = run({ ...chat, action: 'models', refresh: true })
  const next = { ...chat, fresh: false, runID: randomUUID() }
  const slow = run(next)
  await run({ ...next, action: 'stop' })
  assert.deepEqual(await slow, { stopped: true })
  a.pending[3].exit(0)
  a.pending[4].exit(0)
  await probe
  assert.equal(a.pending.length, 5)
})

test('preload drains ordered live events even if the final invoke reply arrives first', async () => {
  const { EventEmitter } = require('node:events')
  const vm = require('node:vm')
  const ipcRenderer = new EventEmitter()
  ipcRenderer.invoke = async () => ({ text: 'final' })
  let desktop
  const contextBridge = {
    exposeInMainWorld: (_, api) => {
      desktop = api
    },
  }
  vm.runInNewContext(fs.readFileSync(require.resolve('../desktop/preload.cjs'), 'utf8'), {
    require: () => ({ ipcRenderer, contextBridge }),
  })
  const scope = {
    action: 'send',
    id: 'host',
    directory: '/demo',
    sessionID: session(),
    route: 'a',
    runID: randomUUID(),
  }
  const items = []
  const job = desktop.agent(scope, (e) => items.push(e.type)).then((r) => items.push(r.text))
  await new Promise(setImmediate)
  ipcRenderer.emit('agent-event', null, { ...scope, route: 'b' }, { type: 'end' })
  ipcRenderer.emit('agent-event', null, scope, { type: 'ready' })
  await new Promise(setImmediate)
  assert.deepEqual(items, ['ready'])
  ipcRenderer.emit('agent-event', null, scope, { type: 'tool' })
  ipcRenderer.emit('agent-event', null, scope, { type: 'end' })
  await job
  ipcRenderer.emit('agent-event', null, scope, { type: 'late' })
  assert.deepEqual(items, ['ready', 'tool', 'final'])
})
