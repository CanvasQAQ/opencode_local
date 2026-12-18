'use strict'

// Optional: node test/consultation-live.cjs. Real OpenCode 1.x, isolated state,
// a temporary project, and an OpenAI-compatible provider on loopback only.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const task = 'A-private: 依据项目资料确定订单有效期'
const context = 'B-private: 订单有效期为七天，出自内部材料'
const background = 'B-background: 等待用户的原任务完成'
const question = '订单有效期是多久？'
const answer = '七天。'
const busy = Promise.withResolvers()
const finish = Promise.withResolvers()
const cancel = new AbortController()
const requests = []

async function provider(req, res) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const { messages, tools, model } = JSON.parse(Buffer.concat(chunks))
  const text = JSON.stringify(messages.filter((m) => m.role === 'user'))
  requests.push({ text, model, tools })
  if (requests.length > 10) return res.writeHead(400).end()
  if (text.includes('cancel-in-flight')) {
    cancel.abort()
    return
  }
  const [, kind, nonce] = text.match(/<<<(ASK|ANSWER)_([a-f0-9]+)>>>/) || []
  let content = model === 'target' ? context : '已收到'
  let tool_calls
  if (text.includes(background) && !kind) {
    busy.resolve()
    await finish.promise
    content = '原任务完成'
  } else if (kind === 'ASK') {
    content = text.includes(answer)
      ? '<<<DONE_' + nonce + '>>>信息足够<<<END_' + nonce + '>>>'
      : '<<<ASK_' + nonce + '>>>' + question + '<<<END_' + nonce + '>>>'
  } else if (kind === 'ANSWER') {
    // Deliberately request an unadvertised tool. The real server must deny it,
    // and only the subsequent complete assistant response should count.
    if (!messages.some((m) => m.role === 'tool')) {
      tool_calls = [
        {
          index: 0,
          id: 'call_bash',
          type: 'function',
          function: {
            name: 'bash',
            arguments: JSON.stringify({
              command: 'echo test > forbidden.txt',
              description: 'probe',
            }),
          },
        },
      ]
    } else {
      content = '<<<ANSWER_' + nonce + '>>>' + answer + '<<<END_' + nonce + '>>>'
    }
  }
  const delta = { role: 'assistant', ...(tool_calls ? { tool_calls } : { content }) }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const finish_reason of [null, tool_calls ? 'tool_calls' : 'stop']) {
    const packet = {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 123,
      model,
      choices: [{ index: 0, delta: finish_reason ? {} : delta, finish_reason }],
    }
    res.write('data: ' + JSON.stringify(packet) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
}

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

function environment(root, port) {
  const config = {
    provider: {
      fixture: {
        name: 'Local',
        npm: '@ai-sdk/openai-compatible',
        options: { baseURL: 'http://127.0.0.1:' + port + '/v1', apiKey: 'fixture' },
        models: { current: { name: 'current' }, target: { name: 'target' } },
      },
    },
    enabled_providers: ['fixture'],
    model: 'fixture/current',
    small_model: 'fixture/current',
    permission: { bash: 'allow' },
    agent: { title: { disable: true }, summary: { disable: true } },
    share: 'disabled',
  }
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: root,
    OPENCODE_TEST_HOME: root,
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_SERVER_PASSWORD: randomUUID(),
    npm_config_registry: 'http://127.0.0.1:1/',
  }
  for (const key of ['CACHE', 'DATA', 'CONFIG', 'STATE'])
    env['XDG_' + key + '_HOME'] = path.join(root, key.toLowerCase())
  for (const key of [
    'MODELS_FETCH',
    'DEFAULT_PLUGINS',
    'AUTOUPDATE',
    'LSP_DOWNLOAD',
    'EXTERNAL_SKILLS',
    'CLAUDE_CODE',
    'SHARE',
    'PROJECT_CONFIG',
  ])
    env['OPENCODE_DISABLE_' + key] = '1'
  return env
}

async function verify(api, directory) {
  const { createConsultation, nextPrompt, acceptReply } = await import(
    '../renderer/consultation.mjs'
  )
  const { readSnapshot, requestTurn, deliveryParts, readRecord } = await import(
    '../renderer/consultation-api.mjs'
  )
  const post = (route, body) => api(route, { method: 'POST', body })
  const a = await post('/session', { title: '当前任务' })
  const b = await post('/session', { title: '订单规则' })
  const model = (s) => ({ providerID: 'fixture', modelID: s === a ? 'current' : 'target' })
  const route = (s) => '/session/' + s.id + '/message'
  const prompt = (s, text) => post(route(s), { model: model(s), parts: [{ type: 'text', text }] })
  for (const [session, text] of [
    [a, task],
    [b, '介绍订单有效期'],
  ])
    assert.equal((await prompt(session, text)).info.finish, 'stop')
  const original = prompt(b, background)
  await Promise.race([busy.promise, original.then(() => assert.fail('B should still be busy'))])
  // OpenCode may attach its own summary.diffs asynchronously during a turn.
  const history = async () =>
    (await api(route(b))).map(({ info: { summary, ...info }, parts }) => ({ info, parts }))
  const before = await history()
  assert.equal((await api('/session/status'))[b.id].type, 'busy')
  const signal = AbortSignal.timeout(15000)
  const state = createConsultation(b.title)
  const knownIDs = new Set([a.id, b.id])
  const snapshots = new Map()
  snapshots.set(a, await readSnapshot(api, a, signal))
  const initial = requests.length
  const hasShell = (req) => req.tools?.some((t) => t.function?.name === 'bash')
  assert.ok(requests.every(hasShell), 'Source sessions should have normal tools')
  const verifySessions = async () =>
    assert.deepEqual((await api('/session')).map((s) => s.id).sort(), [a.id, b.id].sort())
  for (const session of [a, b, a]) {
    const request = nextPrompt(state)
    if (session === b) snapshots.set(b, await readSnapshot(api, b, signal, state.question))
    const snapshot = snapshots.get(session)
    const { row, sessionID, messageID } = await requestTurn({
      api,
      directory,
      knownIDs,
      snapshot,
      prompt: request.text,
      model: snapshot.model,
      agent: snapshot.agent,
      signal,
    })
    assert.ok(acceptReply(state, { ...request, sessionID, messageID }, row))
    await verifySessions()
  }
  const turns = requests.slice(initial)
  assert.deepEqual(
    turns.map((r) => r.model),
    ['current', 'target', 'target', 'current'],
  )
  for (const { text, model, tools } of turns) {
    assert.ok(!tools?.length)
    assert.ok(!text.includes(background))
    assert.equal(text.includes(task), model === 'current')
    assert.equal(text.includes(context), model === 'target')
    if (model === 'target') assert.ok(text.includes(question))
  }
  assert.equal(fs.existsSync(path.join(directory, 'forbidden.txt')), false)
  assert.deepEqual(await api('/permission'), [])
  assert.equal(state.phase, 'ended')
  assert.deepEqual(state.rounds, [{ question, answer }])
  const parts = deliveryParts(state, b.title)
  await post('/session/' + a.id + '/prompt_async', { parts, model: model(a), agent: 'build' })
  let delivered
  for (let i = 0; i < 100; i++) {
    const rows = await api(route(a))
    delivered = rows.find((m) => readRecord(m.parts))
    if (
      delivered &&
      rows.some((m) => m.info.parentID === delivered.info.id && m.info.finish === 'stop')
    )
      break
    delivered = undefined
    await delay(50)
  }
  assert.ok(delivered)
  assert.ok(hasShell(requests.at(-1)))
  assert.ok(requests.at(-1).text.includes(answer))
  assert.ok(!requests.at(-1).text.includes(context))
  assert.ok(delivered.parts.some((p) => p.synthetic && p.metadata))
  assert.deepEqual(readRecord(delivered.parts), { title: b.title, rounds: state.rounds })

  // Cancel while the model is still running. No abort may reach B itself.
  await assert.rejects(
    requestTurn({
      api,
      directory,
      knownIDs,
      snapshot: snapshots.get(b),
      prompt: 'cancel-in-flight',
      model: model(b),
      agent: 'build',
      signal: AbortSignal.any([cancel.signal, signal]),
    }),
    { name: 'AbortError' },
  )
  await verifySessions()
  assert.equal((await api('/session/status'))[b.id].type, 'busy')
  assert.deepEqual(await history(), before)
  finish.resolve()
  const completed = await original
  assert.equal(completed.info.finish, 'stop')
  assert.ok(completed.parts.some((p) => p.text === '原任务完成'))
}

async function run() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consultation-')))
  const directory = path.join(root, 'project')
  const mock = http.createServer(provider)
  const reserve = http.createServer()
  let server
  try {
    fs.mkdirSync(directory)
    const env = environment(root, await listen(mock))
    const port = await listen(reserve)
    reserve.close()
    const origin = 'http://127.0.0.1:' + port
    const authorization =
      'Basic ' + Buffer.from('opencode:' + env.OPENCODE_SERVER_PASSWORD).toString('base64')
    server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      env,
      cwd: directory,
      stdio: 'ignore',
    })
    let failed
    server.once('error', (err) => {
      failed = err
    })
    async function api(route, { method = 'GET', body, signal, onCursor } = {}) {
      const url = new URL(origin + route)
      url.searchParams.set('directory', directory)
      const res = await fetch(url, {
        method,
        body: JSON.stringify(body),
        redirect: 'error',
        headers: { authorization, 'content-type': 'application/json' },
        signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
      })
      assert.ok(res.ok, route + ' ' + res.status)
      onCursor?.(res.headers.get('x-next-cursor'))
      return res.status === 204 ? null : res.json()
    }
    let health
    for (let i = 0; i < 100 && !health; i++) {
      if (failed) throw failed
      await delay(100)
      health = await api('/global/health').catch(() => null)
    }
    assert.ok(health?.healthy, 'OpenCode failed to start')
    await verify(api, directory)
    console.log(
      'OpenCode',
      health.version,
      'verified isolated consultation, denied tool, clean-up and busy session',
    )
  } finally {
    finish.resolve()
    if (server?.pid && server.exitCode === null) {
      const exited = once(server, 'exit')
      server.kill()
      const timer = setTimeout(() => server.kill('SIGKILL'), 2500)
      await exited
      clearTimeout(timer)
    }
    mock.close()
    mock.closeAllConnections()
    reserve.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
}
run().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
