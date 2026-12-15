'use strict'

const http = require('node:http')
const { createHash } = require('node:crypto')
const { Transform, pipeline } = require('node:stream')
const { InvalidRequest, parseRoute, validateBody, publicData } = require('./gateway-policy.cjs')

const requestLimit = 24 * 1024 * 1024
const responseLimit = 64 * 1024 * 1024
const reason = {
  400: '请求格式无效',
  401: '服务认证失败',
  403: '该操作未获许可，请检查项目、模型或权限设置',
  404: '未找到资源或服务端不支持该功能',
  409: '当前会话状态不允许此操作',
  413: '请求内容过大，请减少附件',
  429: '请求过于频繁，请稍后重试',
  502: '服务未返回有效响应',
  503: '连接已断开，请重新连接',
  504: '服务响应超时',
}

function json(res, status, result) {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) return res.destroy()
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(result))
}
function fail(res, status) {
  json(res, status, { error: reason[status] || '服务请求失败' })
}
async function read(stream, limit, overflow) {
  const chunks = []
  let size = 0
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    if ((size += chunk.length) > limit) throw new InvalidRequest(overflow)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}
async function requestBody(req, route, policy) {
  const withBody = ['POST', 'PUT', 'PATCH'].includes(req.method)
  const hasPayload = req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0
  if (!withBody) {
    if (hasPayload) throw new InvalidRequest()
    return
  }
  let data = {}
  if (hasPayload) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'])) throw new InvalidRequest()
    if (Number(req.headers['content-length']) > requestLimit) throw new InvalidRequest(413)
    const raw = await read(req, requestLimit, 413)
    try {
      data = JSON.parse(raw)
    } catch {
      throw new InvalidRequest()
    }
  }
  validateBody(route, data, policy)
  return hasPayload ? Buffer.from(JSON.stringify(data)) : undefined
}

// Session records may reference external shares and raw provider API failures.
// Don't transport links, headers or provider responses into renderer state.
function scrub(key, value) {
  if (['share', 'responseHeaders', 'responseBody', 'requestBodyValues', '__proto__'].includes(key))
    return undefined
  if (key === 'error' && value?.name === 'APIError') {
    return {
      name: value.name,
      data: {
        message: '模型请求失败',
        statusCode: value.data?.statusCode,
        isRetryable: value.data?.isRetryable,
      },
    }
  }
  return value
}

// OpenCode emits one JSON data line per SSE event. Do not buffer a response
// until completion, or pass through commands instructing clients to open URLs.
function eventStream(directory) {
  let pending = ''
  return new Transform({
    decodeStrings: false,
    transform(chunk, encoding, done) {
      pending += chunk
      const lines = pending.split('\n')
      pending = lines.pop()
      if (pending.length > responseLimit) return done(new Error('Event too large'))
      for (const line of lines) {
        if (!line.trim()) {
          this.push('\n')
          continue
        }
        if (line.startsWith(':')) {
          this.push(':\n')
          continue
        }
        if (/^(?:id|event|retry): *[\w.-]+\r?$/.test(line)) {
          this.push(line + '\n')
          continue
        }
        if (!line.startsWith('data:')) continue
        let envelope
        try {
          envelope = JSON.parse(line.slice(5), scrub)
        } catch {
          continue
        }
        if (
          directory &&
          envelope?.directory &&
          envelope.directory !== directory &&
          envelope.directory !== 'global'
        )
          continue
        const event = envelope?.payload ?? envelope
        if (
          !/^(?:server|session|message|permission|question|file|lsp|vcs|pty|todo|project|worktree|instance|mcp)\./.test(
            event?.type,
          )
        )
          continue
        if (event.type === 'project.updated' && event.properties) delete event.properties.commands
        this.push('data: ' + JSON.stringify(envelope) + '\n')
      }
      done()
    },
  })
}

async function respond(upstream, res, route, policy, trustConfiguredModels) {
  const status = upstream.statusCode
  const type = (upstream.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (status < 200 || status >= 300) {
    upstream.destroy()
    return fail(res, status >= 400 && status < 600 ? status : 502)
  }
  if (status === 204 || upstream.headers['content-length'] === '0') {
    upstream.resume()
    return json(res, status)
  }
  if (route.path === '/event' || route.path === '/global/event') {
    if (type !== 'text/event-stream') throw new InvalidRequest(502)
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Content-Type-Options': 'nosniff',
    })
    res.flushHeaders()
    upstream.setEncoding('utf8')
    pipeline(upstream, eventStream(route.directory), res, () => {})
    return
  }
  if (type !== 'application/json') throw new InvalidRequest(502)
  const raw = await read(upstream, responseLimit, 502)
  const result = publicData(route.path, JSON.parse(raw, scrub), policy, trustConfiguredModels)
  const cursor = upstream.headers['x-next-cursor']
  if (cursor && route.path.endsWith('/message')) res.setHeader('X-Next-Cursor', cursor)
  json(res, status, result)
}

// The desktop server verifies renderer identity and Origin before delegating.
// A gateway belongs to one SSH connection. It never follows HTTP redirects,
// forwards browser cookies or accepts a target supplied by the renderer.
function createGateway({ origin, headers = {}, trustConfiguredModels = false }) {
  const target = new URL(origin)
  if (
    target.protocol !== 'http:' ||
    target.hostname !== '127.0.0.1' ||
    target.origin !== origin ||
    !target.port
  ) {
    throw new Error('转发目标必须是本机回环端口')
  }
  const auth = new Headers(headers).get('authorization')
  const base = {
    hostname: target.hostname,
    port: Number(target.port),
    agent: false,
  }
  const credentials = auth ? { authorization: auth } : {}
  const policies = new Map()
  const active = new Set()
  let closed = false
  const track = (object) => {
    active.add(object)
    object.once('close', () => active.delete(object))
    return object
  }
  function close() {
    closed = true
    for (const object of active) object.destroy()
    active.clear()
    policies.clear()
  }

  async function handle(req, res) {
    if (closed) return fail(res, 503)
    try {
      const route = parseRoute(req)
      let policy = policies.get(route.directory)
      if (!policy) {
        if (policies.size >= 256) policies.delete(policies.keys().next().value)
        policies.set(route.directory, (policy = {}))
      }
      if (route.path === '/provider' || route.path === '/config/providers') delete policy.models
      if (route.path === '/command') delete policy.commands
      const body = await requestBody(req, route, policy)
      if (res.destroyed || closed) return fail(res, 503)
      const event = route.path === '/event' || route.path === '/global/event'
      const outgoing = track(
        http.request({
          ...base,
          method: req.method,
          path: route.remote,
          headers: {
            ...credentials,
            accept: event ? 'text/event-stream' : 'application/json',
            ...(route.path.endsWith('/connect-token') ? { 'x-opencode-ticket': '1', origin } : {}),
            ...(body ? { 'content-type': 'application/json', 'content-length': body.length } : {}),
          },
        }),
      )
      res.once('close', () => outgoing.destroy())
      outgoing.on('error', () => fail(res, 502))
      outgoing.setTimeout(event ? 90000 : 300000, () => {
        fail(res, 504)
        outgoing.destroy()
      })
      outgoing.once('response', (response) => {
        respond(response, res, route, policy, trustConfiguredModels === true).catch(() => {
          response.destroy()
          fail(res, 502)
        })
      })
      outgoing.end(body)
    } catch (error) {
      req.resume()
      fail(res, error instanceof InvalidRequest ? error.status : 502)
    }
  }

  function upgrade(req, socket, head = Buffer.alloc(0)) {
    const reject = () => socket.destroy()
    const key = req.headers['sec-websocket-key']
    if (
      closed ||
      req.method !== 'GET' ||
      req.headers.upgrade?.toLowerCase() !== 'websocket' ||
      req.headers['sec-websocket-version'] !== '13' ||
      !/^[A-Za-z0-9+/]{22}==$/.test(key)
    )
      return reject()
    let route
    try {
      route = parseRoute(req, true)
    } catch {
      return reject()
    }
    track(socket)
    socket.on('error', reject)
    const request = track(
      http.request({
        ...base,
        method: 'GET',
        path: route.remote,
        headers: {
          ...credentials,
          origin,
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': key,
        },
      }),
    )
    socket.once('close', () => request.destroy())
    request.on('error', reject)
    request.setTimeout(15000, () => request.destroy())
    request.once('response', (response) => {
      response.destroy()
      reject()
    })
    request.once('upgrade', (response, peer, extra) => {
      const accept = createHash('sha1')
        .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64')
      if (
        closed ||
        socket.destroyed ||
        response.statusCode !== 101 ||
        response.headers['sec-websocket-accept'] !== accept
      ) {
        peer.destroy()
        return reject()
      }
      track(peer)
      peer.setTimeout(0)
      peer.on('error', reject)
      peer.once('close', reject)
      socket.once('close', () => peer.destroy())
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
          accept +
          '\r\n\r\n',
      )
      if (extra.length) socket.write(extra)
      if (head.length) peer.write(head)
      socket.pipe(peer).pipe(socket)
    })
    request.end()
  }
  return { handle, upgrade, close }
}

module.exports = { createGateway }
