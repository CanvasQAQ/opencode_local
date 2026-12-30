'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { PassThrough } = require('node:stream')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const { createGateway } = require('../desktop/gateway.cjs')
const { isSafeRequest, requestInfo, diagnosis } = require('../desktop/gateway-diagnostics.cjs')
const { observeError } = require('../desktop/http-diagnostics.cjs')

const post = (data) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(data),
})
async function serve(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return 'http://127.0.0.1:' + server.address().port
}
async function setup(t, respond = () => true, options = {}) {
  const requests = []
  const log = []
  const upstream = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({
      url: req.url,
      method: req.method,
      headers: req.headers,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined,
    })
    const result = respond(req, res)
    if (!res.headersSent)
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
  })
  const origin = await serve(t, upstream)
  const gateway = createGateway({
    origin,
    headers: { Authorization: 'Basic server-secret' },
    report: (event) => log.push(event),
    ...options,
  })
  const local = http.createServer(gateway.handle)
  local.on('upgrade', gateway.upgrade)
  const url = await serve(t, local)
  t.after(gateway.close)
  return {
    fetch: (path, init) => fetch(url + '/api' + path, init),
    requests,
    log,
    url,
    origin,
    upstream,
    gateway,
  }
}

test('only accepts an explicit ssh loopback port', () => {
  for (const origin of [
    'http://localhost:9000',
    'http://example.invalid:9000',
    'http://127.0.0.1',
    'http://user@127.0.0.1:9000',
    'http://127.0.0.1:9000/ui',
  ]) {
    assert.throws(() => createGateway({ origin }))
  }
})

test('server owns commands, models, paths, permissions and extension routes', async (t) => {
  const { fetch, requests } = await setup(t)
  const prompt = {
    model: { providerID: 'any', modelID: 'model' },
    variant: 'custom',
    system: 'test',
    tools: { read: true },
    parts: [{ type: 'file', url: 'file:///other/readme', mime: 'text/plain' }],
  }
  for (const [method, path, body] of [
    ['POST', '/session', { permission: [{ action: 'ask', permission: '*', pattern: '*' }] }],
    ['POST', '/session/s/prompt_async', prompt],
    ['POST', '/session/s/command', { command: 'update', arguments: 'file' }],
    ['POST', '/session/s/init', { messageID: 'msg_test' }],
    ['POST', '/session/s/shell', { agent: 'test', command: 'pwd' }],
    ['PATCH', '/session/s/message/m/part/p', { text: 'ok' }],
    ['DELETE', '/session/s/message/m/part/p'],
    ['PATCH', '/config', { model: 'model' }],
    ['POST', '/pty', { cwd: '/other', command: 'sh', args: ['-l'], env: { TEST: 'ok' } }],
    ['DELETE', '/experimental/worktree', { directory: '/other' }],
    ['POST', '/mcp/a%20b/connect', {}],
    ['POST', '/project/git/init', {}],
    ['POST', '/vcs/apply', { patch: 'demo' }],
    ['GET', '/file/content?path=..%2Fother&directory=%2Fwork'],
    ['GET', '/extension/new?x=a&x=b'],
    ['POST', '/session/s/share'],
    ['POST', '/global/upgrade', { target: 'example' }],
  ]) {
    const response = await fetch(path, { ...(body ? post(body) : {}), method })
    assert.equal(response.status, 200)
    const got = requests.at(-1)
    assert.equal(got.url, path)
    assert.equal(got.method, method)
    assert.deepEqual(got.body, body)
  }
  assert.equal((await fetch('//example.invalid/path')).status, 403)
})
test('forwards explicit permission replies unchanged', async (t) => {
  const { fetch, requests } = await setup(t)
  for (const reply of ['once', 'always', 'reject', 'extension']) {
    assert.equal((await fetch('/permission/p/reply', post({ reply }))).status, 200)
    assert.deepEqual(requests.at(-1).body, { reply })
  }
})

test('forwards validated directory context and server credentials only, including for attachments and non-ASCII paths', async (t) => {
  const { fetch, requests } = await setup(t, (req, res) => {
    if (req.url.includes('prompt_async')) return res.writeHead(204).end()
    return { id: 'session', share: { url: 'not-public' } }
  })
  const dir = '/home/dev/项目 a'
  const first = await fetch('/session?roots=true', {
    headers: {
      authorization: 'Bearer client',
      cookie: 'private',
      'x-chamber-local': 'secret',
      'x-opencode-directory': encodeURIComponent(dir),
    },
  })
  assert.deepEqual(await first.json(), { id: 'session', share: { url: 'not-public' } })
  const call = requests[0]
  assert.equal(call.headers.authorization, 'Basic server-secret')
  assert.equal(call.headers.cookie, undefined)
  assert.equal(call.headers['x-chamber-local'], undefined)
  assert.equal(new URL(call.url, 'http://localhost').searchParams.get('directory'), dir)
  const prompt = {
    agent: 'build',
    parts: [
      { type: 'text', text: '你好' },
      {
        type: 'file',
        mime: 'text/plain',
        url: 'file://' + encodeURI(dir + '/test'),
      },
      { type: 'file', mime: 'image/png', url: 'data:image/png;base64,AQ==' },
    ],
  }
  assert.equal(
    (await fetch('/session/s/prompt_async?directory=' + encodeURIComponent(dir), post(prompt)))
      .status,
    204,
  )
  assert.deepEqual(requests[1].body, prompt)
})

test('retains original routes, response fields, cursor and actionable server errors', async (t) => {
  const payload = {
    models: { a: {}, b: {} },
    commands: ['export', 'sync'],
    hidden: true,
    options: { sample: 'value' },
    error: { name: 'APIError', data: { message: 'specific failure' } },
  }
  const { fetch, requests } = await setup(t, (req, res) => {
    res.setHeader('X-Next-Cursor', 'next')
    if (req.url === '/error')
      res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
    return payload
  })
  for (const url of [
    '/provider',
    '/config/providers',
    '/config',
    '/agent',
    '/command',
    '/skill',
    '/project',
    '/error',
  ]) {
    const r = await fetch(url)
    assert.equal(requests.at(-1).url, url)
    assert.equal(r.status, url === '/error' ? 403 : 200)
    assert.equal(r.headers.get('x-next-cursor'), 'next')
    assert.deepEqual(await r.json(), payload)
  }
})
test('streams bodies over the former local limits', async (t) => {
  const { fetch, requests } = await setup(t, (_, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    const chunk = Buffer.alloc(1024 * 1024, 97)
    for (let n = 0; n < 65; n++) res.write(chunk)
    res.end()
  })
  const r = await fetch('/session/s/message', post({ data: 'a'.repeat(25 * 1024 * 1024) }))
  let size = 0
  for await (const chunk of r.body) size += chunk.length
  assert.equal(size, 65 * 1024 * 1024)
  assert.equal(requests[0].body.data.length, 25 * 1024 * 1024)
})
test('blocks redirects, html, response credentials and untrusted upstream errors', async (t) => {
  const { fetch, requests } = await setup(t, (req, res) => {
    if (req.url === '/path') return res.writeHead(302, { Location: '/session' }).end()
    if (req.url === '/session')
      return res.writeHead(200, { 'content-type': 'text/html' }).end('secret')
    return res.writeHead(401, { 'WWW-Authenticate': 'Basic', 'set-cookie': 'secret' }).end('secret')
  })
  for (const [path, status] of [
    ['/path', 502],
    ['/session', 502],
    ['/vcs', 401],
  ]) {
    const resp = await fetch(path)
    assert.equal(resp.status, status)
    assert.equal(resp.headers.get('set-cookie'), null)
    assert.equal(resp.headers.get('www-authenticate'), null)
    assert.doesNotMatch(await resp.text(), /secret/)
  }
  assert.equal(requests.length, 3)
})

test('gateway reports only fixed operation names and safe upstream failure details', async (t) => {
  const { fetch, upstream, log } = await setup(t, (req, res) => {
    if (req.url.startsWith('/session/'))
      return res.writeHead(429, 'private', { 'Content-Type': 'application/json' }).end('"private"')
    if (req.url.startsWith('/path')) return res.writeHead(302, { location: '/private' }).end()
    if (req.url.startsWith('/private'))
      return res.writeHead(200, { 'content-type': 'text/html' }).end('private')
    if (req.url.startsWith('/file')) return res.writeHead(200).destroy()
    res.writeHead(404).end()
  })
  for (const route of ['/config/providers', '/question', '/pty/private/connect-token'])
    assert.equal((await fetch(route)).status, 404)
  assert.deepEqual(log, [])
  const response = await fetch(
    '/session/private/message?directory=/private',
    post({ text: 'private' }),
  )
  assert.equal(response.status, 429)
  assert.equal(await response.json(), 'private')
  for (const route of ['/path', '/private', '/file']) assert.equal((await fetch(route)).status, 502)
  await new Promise((resolve) => upstream.close(resolve))
  assert.equal((await fetch('/session')).status, 502)
  assert.deepEqual(
    log.map((e) => e.reason),
    ['HTTP_429', 'HTTP_302', 'RESPONSE_TYPE', 'ECONNRESET', 'ECONNREFUSED'],
  )
  assert.ok(log.every((e) => e.stage === 'request'))
  assert.ok(log.every((e) => Number.isSafeInteger(e.durationMs) && e.durationMs >= 0 && e.hint))
  assert.match(log[0].message, /发送消息.*HTTP 429/)
  assert.deepEqual(
    log.map((e) => e.request),
    ['POST /session/:id/message', 'GET /path', 'GET /*', 'GET /file', 'GET /session'],
  )
  assert.doesNotMatch(JSON.stringify(log), /private|secret|127\.0\.0\.1/)
})

test('the HTTP observer skips unavailable, compressed, incomplete and over-limit bodies', async () => {
  const json = { 'content-type': 'Application/Problem+JSON; charset=utf-8' }
  for (const [headers, complete, expected] of [
    [undefined, true, undefined],
    [{ ...json, 'content-encoding': 'gzip' }, true, undefined],
    [{ ...json, 'content-length': '8193' }, true, undefined],
    [json, false, undefined],
    [json, undefined, { code: 'EACCES' }],
  ]) {
    const response = Object.assign(new PassThrough(), { statusCode: 500, headers, complete })
    const result = new Promise((resolve) =>
      observeError(response, (status, data) => resolve({ status, data })),
    )
    response.end('{"code":"EACCES"}')
    assert.deepEqual(await result, { status: 500, data: expected })
    response.destroy()
  }
})

test('the HTTP observer lets a slow stream continue after its time budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const response = Object.assign(new PassThrough(), {
    statusCode: 500,
    headers: { 'content-type': 'text/plain' },
  })
  const calls = []
  observeError(response, (status, data) => calls.push([status, data]))
  response.write('EACCES')
  t.mock.timers.tick(1000)
  assert.deepEqual(calls, [[500, undefined]])
  assert.equal(response.destroyed, false)
  const end = once(response, 'end')
  response.end(' private')
  await end
  assert.equal(calls.length, 1)
})

test('diagnostics use a static allowlist for methods, route templates and server facts', () => {
  for (const [method, path, template] of [
    ['GET', '/global/health', 'GET /global/health'],
    ['GET', '/session/status', 'GET /session/status'],
    ['GET', '/session/private/message?before=private', 'GET /session/:id/message'],
    [
      'PATCH',
      '/session/private/message/private/part/private',
      'PATCH /session/:id/message/:id/part/:id',
    ],
    ['GET', '/api/fs/read/private/file?directory=private', 'GET /api/fs/read/:path'],
    ['GET', '/session/private/private', 'GET /*'],
    ['private', '/session', 'OTHER /*'],
  ]) {
    assert.equal(requestInfo(method, path).request, template)
    assert.ok(isSafeRequest(template))
    if (template !== method + ' ' + path) assert.ok(!isSafeRequest(method + ' ' + path))
  }
  const info = requestInfo('POST', '/session/private/prompt_async')
  for (const [data, pattern] of [
    [{ _tag: 'SessionNotFoundError' }, /未找到该会话/],
    [{ name: 'ProviderAuthError', data: { providerID: 'private' } }, /供应商认证失败/],
    [{ error: { name: 'APIError', data: { statusCode: 429 } } }, /上游.*429/],
    [{ code: 'ENOSPC' }, /空间不足/],
    ['permission denied: private', /拒绝/],
    ['Error: connect ECONNREFUSED 127.0.0.1:12345', /服务端报告.*ECONNREFUSED/],
    ['SQLiteError: database is locked', /数据库/],
    [{ error: { name: { toString: null }, data: { responseBody: 'ENOSPC' } } }, /无法.*确定/],
  ]) {
    const result = diagnosis(info, 500, data)
    assert.match(result.detail, pattern)
    assert.doesNotMatch(JSON.stringify(result), /private|127\.0\.0\.1/)
  }
})

test(
  'HTTP 500 records the failing operation, elapsed time and classified remote cause while streaming',
  { timeout: 5000 },
  async (t) => {
    const body = JSON.stringify({
      name: 'UnknownError',
      data: { message: 'Error: EACCES: permission denied, open /private', responseBody: 'secret' },
    })
    let finish
    const { fetch, log } = await setup(t, (_, res) => {
      res.writeHead(500, 'private', {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      })
      res.write(body.slice(0, 10))
      finish = () => res.end(body.slice(10))
    })
    const response = await fetch('/session/private/message?directory=private')
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    const first = await reader.read()
    assert.equal(first.value, body.slice(0, 10))
    await new Promise((resolve) => setTimeout(resolve, 25))
    finish()
    let received = first.value
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      received += value
    }
    assert.equal(received, body)
    assert.equal(log.length, 1)
    assert.equal(log[0].request, 'GET /session/:id/message')
    assert.equal(log[0].reason, 'HTTP_500')
    assert.match(log[0].message, /读取会话记录.*HTTP 500/)
    assert.match(log[0].detail, /权限不足.*EACCES/)
    assert.match(log[0].hint, /远端.*权限/)
    assert.ok(log[0].durationMs >= 20)
    assert.doesNotMatch(JSON.stringify(log), /private|secret|127\.0\.0\.1/)
  },
)

test('unknown and oversize HTTP 500 responses never expose contents or recommend replaying writes', async (t) => {
  const { fetch, log } = await setup(t, (req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    if (req.url.startsWith('/session')) return res.end('{"error":"private"}')
    res.write('{"name":"ProviderAuthError",')
    res.end('"private":"' + 'secret'.repeat(5000) + '"}')
  })
  const response = await fetch(
    '/session/private/prompt_async?ticket=private',
    post({ text: 'private' }),
  )
  assert.deepEqual(await response.json(), { error: 'private' })
  const oversized = await fetch('/private')
  assert.equal((await oversized.json()).private.length, 30000)
  assert.equal(log.length, 2)
  assert.equal(log[0].request, 'POST /session/:id/prompt_async')
  assert.match(log[0].message, /发送消息.*HTTP 500/)
  assert.match(log[0].hint, /核对会话.*避免重复发送/)
  for (const event of log) {
    assert.match(event.detail, /远端服务已应答.*无法.*确定/)
    assert.match(event.hint, /OpenCode 日志/)
  }
  assert.doesNotMatch(JSON.stringify(log), /认证失败|private|secret|127\.0\.0\.1/)
})

test(
  'canceling an incomplete HTTP error also cancels classification',
  { timeout: 5000 },
  async (t) => {
    let stopped
    const { fetch, log } = await setup(t, (_, res) => {
      stopped = once(res, 'close')
      res.writeHead(500, { 'Content-Type': 'text/plain' })
      res.write('Error: EACCES: private')
    })
    const response = await fetch('/session')
    await response.body.cancel()
    await stopped
    assert.deepEqual(log, [])
  },
)

test(
  'event reports distinguish failures from global fallback and unsubscribe',
  { timeout: 5000 },
  async (t) => {
    const { gateway, log } = await setup(t, (req, res) => {
      if (req.url === '/global/event') return res.writeHead(404).end()
      if (req.url.includes('denied')) return res.writeHead(403).end('private')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: private\n\n')
      if (req.url.includes('dropped')) res.end()
    })
    const watch = (directory, kind) =>
      new Promise((resolve) => {
        gateway.watch(directory, (event) => {
          if (event === kind) resolve()
        })
      })
    await watch('', 'unsupported')
    await watch('/private', 'open')
    gateway.watch('/private', null)
    await watch('/private/denied', 'error')
    await watch('/private/dropped', 'error')
    assert.deepEqual(
      log.map((e) => [e.stage, e.reason]),
      [
        ['events', 'HTTP_403'],
        ['events', 'STREAM_CLOSED'],
      ],
    )
    assert.ok(log.every((e) => e.request === 'GET /event'))
    assert.doesNotMatch(JSON.stringify(log), /private|secret|127\.0\.0\.1/)
  },
)

test('terminal handshake errors omit the PTY id and ticket', { timeout: 5000 }, async (t) => {
  const { url, log } = await setup(t, (_, res) => res.writeHead(401).end('private'))
  const ws = new WebSocket(url.replace('http:', 'ws:') + '/api/pty/private/connect?ticket=secret')
  await once(ws, 'error')
  assert.equal(log[0].request, 'GET /pty/:id/connect')
  assert.deepEqual(
    log.map((e) => [e.stage, e.reason]),
    [['terminal', 'HTTP_401']],
  )
  assert.doesNotMatch(JSON.stringify(log), /private|secret|127\.0\.0\.1/)
})

test(
  'streams split UTF-8 deltas before completion, preserves global events, closes pending requests',
  { timeout: 5000 },
  async (t) => {
    const { fetch, gateway, log } = await setup(t, (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const chunk = Buffer.from(
        'data: {"directory":"/other","payload":{"type":"session.updated","properties":"private"}}\n\ndata: {"directory":"/demo","payload":{"type":"message.part.delta","properties":{"delta":"你好"}}}\n\n',
      )
      const split = chunk.indexOf('好') + 1
      res.write(chunk.subarray(0, split))
      setImmediate(() => res.write(chunk.subarray(split)))
    })
    const response = await fetch('/global/event?directory=/demo')
    assert.equal(response.status, 200)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let raw = ''
    while (!raw.includes('你好'))
      raw += decoder.decode((await reader.read()).value, { stream: true })
    assert.match(raw, /private/)
    gateway.close()
    assert.equal((await fetch('/session')).status, 503)
    await reader.cancel().catch(() => {})
    assert.deepEqual(log, [])
  },
)

test(
  'only the PTY WebSocket upgrades, sends server auth and same-target origin',
  { timeout: 5000 },
  async (t) => {
    const { upstream, url, origin, gateway, log } = await setup(t)
    let received
    upstream.on('upgrade', (req, socket) => {
      received = req
      const accept = createHash('sha1')
        .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64')
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
          accept +
          '\r\n\r\n',
      )
      socket.write(Buffer.from([0x81, 2, 0x6f, 0x6b]))
    })
    const bad = new WebSocket(url.replace('http:', 'ws:') + '/api/session/connect')
    await once(bad, 'error')
    assert.equal(received, undefined)
    const ws = new WebSocket(
      url.replace('http:', 'ws:') + '/api/pty/abc/connect?directory=/code&cursor=0',
    )
    const [message] = await once(ws, 'message')
    assert.equal(message.data, 'ok')
    assert.equal(received.headers.authorization, 'Basic server-secret')
    assert.equal(received.headers.origin, origin)
    const closed = once(ws, 'close')
    gateway.close()
    await closed
    assert.deepEqual(log, [])
  },
)

test(
  'end-to-end fixture: new session, SSE reply, permission, question, abort, fork, rename and switch',
  { timeout: 5000 },
  async (t) => {
    const fixture = await require('./fixture.cjs').startFixture()
    const gateway = createGateway(fixture)
    const base = await serve(t, http.createServer(gateway.handle))
    t.after(() => {
      gateway.close()
      fixture.close()
    })
    async function api(path, init, directory = '/work/demo') {
      const response = await fetch(
        base + '/api' + path + '?directory=' + encodeURIComponent(directory),
        init,
      )
      assert.ok(response.ok, path + ' ' + response.status)
      if (response.status !== 204) return response.json()
    }
    const stream = await fetch(base + '/api/event?directory=/work/demo')
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    async function next(type) {
      while (true) {
        while (!buffer.includes('\n\n')) {
          const chunk = await reader.read()
          assert.equal(chunk.done, false)
          buffer += chunk.value
        }
        const end = buffer.indexOf('\n\n')
        const payload = JSON.parse(buffer.slice(6, end))
        buffer = buffer.slice(end + 2)
        if (payload.type === type) return payload.properties
      }
    }
    const { id } = await api('/session', post({ title: '测试' }))
    assert.equal((await next('session.created')).info.id, id)
    const session = '/session/' + id
    const prompt = (text) =>
      api(session + '/prompt_async', post({ parts: [{ type: 'text', text }] }))
    await prompt('hello')
    assert.equal((await next('message.part.delta')).delta, '收到：')
    assert.equal((await next('message.part.delta')).delta, 'hello')
    await next('session.idle')
    assert.equal((await api(session + '/message')).at(-1).parts[0].text, '收到：hello')
    await prompt('请求审批')
    const permission = await next('permission.asked')
    await api('/permission/' + permission.id + '/reply', post({ reply: 'once' }))
    await next('session.idle')
    assert.deepEqual(await api('/permission'), [])
    await prompt('请提问')
    const question = await next('question.asked')
    await api('/question/' + question.id + '/reply', post({ answers: [['中文']] }))
    await next('session.idle')
    await prompt('长任务')
    assert.equal((await api('/session/status'))[id].type, 'busy')
    await api(session + '/abort', post({}))
    assert.equal((await api('/session/status'))[id].type, 'idle')
    assert.equal((await api(session + '/fork', post({}))).title, '分支会话')
    await api(session, { ...post({ title: '新标题' }), method: 'PATCH' })
    assert.equal((await api(session)).title, '新标题')
    assert.deepEqual(await api('/session', undefined, '/work/other'), [])
    await reader.cancel()
  },
)

test('every bundled SDK method and path reaches only the configured fixture', async (t) => {
  const source = require('node:fs').readFileSync(
    'node_modules/@opencode-ai/sdk/dist/v2/gen/sdk.gen.js',
    'utf8',
  )
  const { fetch, requests } = await setup(t)
  const templates = [...source.matchAll(/\.(get|post|put|delete|patch)\(\{\s*url: "([^"]+)"/g)]
  assert.equal(templates.length, source.match(/url: "/g).length)
  for (const [, verb, template] of templates) {
    const method = verb.toUpperCase()
    const path = template.replace(/\{\w+\}|\*/g, 'fixture')
    const response = await fetch(path, { method })
    assert.equal(response.status, 200, path)
    assert.equal(await response.json(), true)
    assert.equal(requests.at(-1).url, path)
    assert.equal(requests.at(-1).method, method)
  }
})

function downloadPath(t) {
  const fs = require('node:fs')
  const path = require('node:path')
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'chamber-save-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'chosen')
  fs.writeFileSync(file, 'previous')
  return {
    file,
    read() {
      assert.deepEqual(fs.readdirSync(dir), ['chosen'])
      return fs.readFileSync(file)
    },
  }
}

test('downloads use the active tunnel, exact project and file bytes, including empty files', async (t) => {
  const target = downloadPath(t)
  const data = Buffer.from([0, 255, 13, 10, 32, 0])
  const { gateway, requests } = await setup(t, (req, res) => {
    res
      .writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="other"',
      })
      .end(req.url.includes('empty') ? Buffer.alloc(0) : data)
  })
  const directory = '/项目/a & b'
  const result = await gateway.download(directory, 'src/图 #1?%.png', async (name) => {
    assert.equal(name, '图 #1_%.png')
    return target.file
  })
  assert.equal(result.saved, true)
  assert.deepEqual(target.read(), data)
  const url = new URL(requests[0].url, 'http://localhost')
  assert.equal(url.searchParams.get('location[directory]'), directory)
  assert.equal(decodeURIComponent(url.pathname), '/api/fs/read/src/图 #1?%.png')
  assert.equal(requests[0].headers.authorization, 'Basic server-secret')
  await gateway.download(directory, 'empty', () => target.file)
  assert.equal(target.read().length, 0)
})

test('download progress counts raw bytes and only uses a known total', async (t) => {
  const target = downloadPath(t)
  const { gateway } = await setup(t, (req, res) => {
    if (req.url.includes('known')) res.setHeader('Content-Length', '6')
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end('中文')
  })
  for (const file of ['known', 'chunked']) {
    const progress = []
    await gateway.download(
      '/demo',
      file,
      () => target.file,
      (value) => progress.push(value),
    )
    assert.deepEqual(progress.at(-1), { received: 6, total: file === 'known' ? 6 : null })
    assert.equal(target.read().toString(), '中文')
  }
})

test('legacy downloads report JSON bytes before decoding and flush the final chunk', async (t) => {
  const target = downloadPath(t)
  const content = '中文\n'.repeat(100)
  const body = Buffer.from(JSON.stringify({ type: 'text', content }))
  let finish
  const { gateway } = await setup(t, (req, res) => {
    if (req.url.startsWith('/api/fs/read/')) return res.writeHead(404).end()
    if (req.url.includes('known')) res.setHeader('Content-Length', body.length)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    // Wait for the first progress event while a UTF-8 character is incomplete.
    res.write(body.subarray(0, split))
    finish = () => res.end(body.subarray(split))
  })
  const split = body.indexOf('中') + 1
  for (const file of ['known', 'chunked']) {
    const total = file === 'known' ? body.length : null
    const progress = []
    const fallback = setTimeout(() => finish(), 2000)
    try {
      await gateway.download(
        '/demo',
        file,
        () => target.file,
        (value) => {
          progress.push(value)
          if (value.received === split) finish()
        },
      )
    } finally {
      clearTimeout(fallback)
    }
    assert.deepEqual(progress.slice(-2), [
      { received: split, total },
      { received: body.length, total },
    ])
    assert.equal(target.read().toString(), content)
  }
})

test('legacy text and encoded content are supported but missing binary payloads are never saved', async (t) => {
  const target = downloadPath(t)
  let body = { type: 'text', content: '中文\r\n  ' }
  const { gateway, requests, log } = await setup(t, (req, res) => {
    if (req.url.startsWith('/api/fs/read/')) return res.writeHead(404).end()
    return body
  })
  const save = () => gateway.download('/demo', 'src/index.js', () => target.file)
  await save()
  assert.equal(requests[1].url, '/file/content?directory=%2Fdemo&path=src%2Findex.js')
  assert.equal(target.read().toString(), body.content)
  body = { type: 'binary', encoding: 'base64', content: 'AP8=' }
  await save()
  body = { type: 'binary', content: '' }
  await assert.rejects(save(), /未返回完整内容/)
  body = { type: 'binary', encoding: 'base64', content: 'invalid' }
  await assert.rejects(save(), /未返回完整内容/)
  assert.deepEqual(target.read(), Buffer.from([0, 255]))
  assert.deepEqual(log, [])
})

test('invalid paths, cancellation, redirects, denied and interrupted reads preserve the destination', async (t) => {
  const target = downloadPath(t)
  const { gateway, requests, log } = await setup(t, (req, res) => {
    if (req.url.includes('broken')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 100 })
      res.write('short')
      setImmediate(() => res.destroy())
      return
    }
    if (req.url.includes('denied')) return res.writeHead(403).end()
    if (req.url.includes('redirect'))
      return res.writeHead(302, { location: 'http://invalid.local' }).end()
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>web app</html>')
  })
  for (const file of ['../demo', 'x/../file', '/absolute', 'a//b', 'x\0y', '.'])
    await assert.rejects(
      gateway.download('/demo', file, () => assert.fail('unexpected dialog')),
      /项目内/,
    )
  assert.deepEqual(await gateway.download('/demo', 'cancel', () => null), { canceled: true })
  assert.equal(requests.length, 0)
  for (const file of ['broken', 'redirect', 'denied', 'html']) {
    await assert.rejects(gateway.download('/demo', file, () => target.file))
    assert.equal(target.read().toString(), 'previous')
  }
  assert.equal(requests.length, 5)
  assert.ok(requests[4].url.startsWith('/file/content?'))
  assert.deepEqual(
    log.map((e) => e.reason),
    ['ECONNRESET', 'HTTP_302', 'HTTP_403'],
  )
})

test('remote plugin host API is scoped to the current directory and only disposes that instance', async (t) => {
  const { gateway, requests, log } = await setup(t, (req, res) => {
    if (req.url.startsWith('/command?'))
      res.writeHead(302, { location: 'https://invalid.test/' }).end()
    return true
  })
  const dir = '/tmp/工作区?&x'
  assert.equal(await gateway.pluginRequest(dir, '/instance/dispose'), true)
  assert.equal(requests[0].method, 'POST')
  assert.equal(new URL(requests[0].url, 'http://127.0.0.1').searchParams.get('directory'), dir)
  assert.equal(requests[0].headers.authorization, 'Basic server-secret')
  await assert.rejects(gateway.pluginRequest(dir, '/global/dispose'))
  await assert.rejects(gateway.pluginRequest(dir, '/command'))
  assert.equal(requests.length, 2)
  gateway.close()
  await assert.rejects(gateway.pluginRequest(dir, '/session/status'))
  assert.deepEqual(
    log.map((e) => e.reason),
    ['HTTP_302'],
  )
})
