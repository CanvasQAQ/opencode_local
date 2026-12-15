'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const { createGateway } = require('../desktop/gateway.cjs')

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
    ...options,
  })
  const local = http.createServer(gateway.handle)
  local.on('upgrade', gateway.upgrade)
  const url = await serve(t, local)
  t.after(gateway.close)
  return {
    fetch: (path, init) => fetch(url + '/api' + path, init),
    requests,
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

test('rejects non-API routes, mutations, sharing, policy overrides and untrusted attachments locally', async (t) => {
  const { fetch, requests } = await setup(t)
  for (const [path, init] of [
    ['/'],
    ['/config', { ...post({ model: 'unsafe' }), method: 'PATCH' }],
    ['/global/upgrade', post({})],
    ['/session/s/share', post({})],
    ['/provider/auth'],
    ['/mcp', post({})],
    ['/session', post({ permission: [] })],
    ['/session/s', { ...post({ permission: [] }), method: 'PATCH' }],
    ['/session/s/prompt_async', post({ system: 'bypass', parts: [] })],
    [
      '/session/s/prompt_async',
      post({
        parts: [{ type: 'file', mime: 'text/plain', url: 'https://example.invalid' }],
      }),
    ],
    [
      '/session/s/prompt_async?directory=/code',
      post({
        parts: [{ type: 'file', mime: 'text/plain', url: 'file:///etc/passwd' }],
      }),
    ],
    [
      '/session/s/prompt_async?directory=/code',
      post({
        parts: [
          {
            type: 'file',
            mime: 'text/plain',
            url: 'file:///code/%2E%2E/secret',
          },
        ],
      }),
    ],
    ['/permission/p/reply', post({ reply: 'unknown' })],
    ['/pty', post({ env: { MODE: 'unsafe' } })],
    ['/pty', post({ command: 'not-approved' })],
    ['/session/s/shell', post({ command: 'not-approved' })],
    ['/session?directory=/one&directory=/two'],
    ['/file?path=../secrets'],
    ['/file?directory=/a&path=/b/secret'],
    ['/session?directory=/one', { headers: { 'x-opencode-directory': '/two' } }],
    ['/session?workspace=other'],
    ['/session/%2F%2Fexample.invalid/message'],
    ['/session/s/message?limit=40&target=external'],
  ]) {
    assert.ok((await fetch(path, init)).status >= 400, path)
  }
  assert.equal(requests.length, 0)
})

test('forwards explicit permission replies unchanged and rejects unknown replies', async (t) => {
  const { fetch, requests } = await setup(t)
  for (const reply of ['once', 'always', 'reject']) {
    assert.equal((await fetch('/permission/p/reply', post({ reply }))).status, 200)
    assert.deepEqual(requests.at(-1).body, { reply })
  }
  const count = requests.length
  for (const reply of ['unknown', '', true, null])
    assert.equal((await fetch('/permission/p/reply', post({ reply }))).status, 403)
  assert.equal(requests.length, count)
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
  assert.deepEqual(await first.json(), { id: 'session' })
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

test('uses configured models only, enforces model and variant per directory, redacts keys, headers and endpoint details', async (t) => {
  const { fetch, requests } = await setup(t, (req) =>
    req.url.startsWith('/config/providers')
      ? {
          providers: [
            {
              id: 'p',
              key: 'secret',
              env: ['secret'],
              options: { url: 'secret' },
              models: {
                primary: {
                  api: { url: 'secret' },
                  headers: { key: 'secret' },
                  variants: {
                    high: { token: 'secret' },
                    unsafe: { disabled: true },
                  },
                },
                other: { name: 'hidden' },
              },
            },
          ],
          default: { p: 'primary' },
        }
      : true,
  )
  const data = await (await fetch('/provider?directory=/one')).json()
  assert.equal(requests[0].url, '/config/providers?directory=%2Fone')
  assert.doesNotMatch(JSON.stringify(data), /secret|hidden/)
  assert.deepEqual(data.connected, ['p'])
  const prompt = {
    parts: [],
    model: { providerID: 'p', modelID: 'primary' },
    variant: 'high',
  }
  const send = (directory, body = prompt) =>
    fetch('/session/s/prompt_async?directory=' + directory, post(body))
  assert.equal((await send('/one')).status, 200)
  assert.equal((await send('/two')).status, 403)
  assert.equal((await send('/one', { ...prompt, variant: 'unknown' })).status, 403)
  assert.equal((await send('/one', { ...prompt, variant: 'unsafe' })).status, 403)
  assert.equal(
    (
      await send('/one', {
        ...prompt,
        model: { providerID: 'p', modelID: 'other' },
      })
    ).status,
    403,
  )
  assert.equal((await fetch('/session/s/summarize?directory=/one', post(prompt.model))).status, 200)
  assert.equal(
    (
      await fetch(
        '/session/s/summarize?directory=/one',
        post({ providerID: 'p', modelID: 'other' }),
      )
    ).status,
    403,
  )
})

test('trusted mode is explicit, only configured models are available; command templates and agent prompts never pass through', async (t) => {
  const { fetch } = await setup(
    t,
    (req) => {
      if (req.url === '/command')
        return [{ name: 'share' }, { name: 'review', template: 'private' }]
      if (req.url === '/agent')
        return [
          { name: 'plan', prompt: 'private', permission: [], options: {} },
          { name: 'secret', hidden: true },
        ]
      if (req.url === '/skill') return [{ name: 'local', content: 'private' }]
      if (req.url === '/config/providers')
        return {
          providers: [{ id: 'ai', models: { 'it/second': {} } }],
          default: {},
        }
      return true
    },
    { trustConfiguredModels: true },
  )
  assert.deepEqual(await (await fetch('/command')).json(), [{ name: 'review' }])
  assert.deepEqual(await (await fetch('/agent')).json(), [{ name: 'plan' }])
  assert.deepEqual(await (await fetch('/skill')).json(), [{ name: 'local' }])
  assert.equal((await fetch('/config/providers')).status, 200)
  const run = (command) =>
    fetch('/session/s/command', post({ command, arguments: '', model: 'ai/it/second' }))
  assert.equal((await run('review')).status, 200)
  assert.ok(
    (await fetch('/session/s/summarize', post({ providerID: 'ai/it', modelID: 'second' })))
      .status >= 400,
  )
  assert.equal((await run('share')).status, 403)
  assert.equal((await run('unknown')).status, 403)
})

test('exposes only selected defaults and agent model references without configuration secrets', async (t) => {
  const { fetch, requests } = await setup(t, (req) =>
    req.url.startsWith('/config')
      ? {
          default_agent: 'review',
          model: 'local/code',
          provider: { token: 'secret' },
          mcp: { url: 'secret' },
          instructions: ['secret'],
          permission: { edit: 'allow' },
        }
      : [
          {
            name: 'review',
            mode: 'primary',
            model: { providerID: 'local', modelID: 'code', key: 'secret' },
            prompt: 'secret',
            options: { secret: true },
          },
        ],
  )
  assert.deepEqual(await (await fetch('/config?directory=/demo')).json(), {
    default_agent: 'review',
    model: 'local/code',
  })
  assert.deepEqual(await (await fetch('/agent?directory=/demo')).json(), [
    {
      name: 'review',
      mode: 'primary',
      model: { providerID: 'local', modelID: 'code' },
    },
  ])
  assert.equal(requests[0].url, '/config?directory=%2Fdemo')
  const count = requests.length
  assert.equal(
    (await fetch('/config', { ...post({ model: 'other' }), method: 'PATCH' })).status,
    403,
  )
  assert.equal(requests.length, count)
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

test(
  'streams split UTF-8 deltas before completion, ignores unrelated directories, closes pending requests',
  { timeout: 5000 },
  async (t) => {
    const { fetch, gateway } = await setup(t, (req, res) => {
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
    assert.doesNotMatch(raw, /private/)
    gateway.close()
    assert.equal((await fetch('/session')).status, 503)
    await reader.cancel().catch(() => {})
  },
)

test(
  'only the PTY WebSocket upgrades, sends server auth and same-target origin',
  { timeout: 5000 },
  async (t) => {
    const { upstream, url, origin, gateway } = await setup(t)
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
