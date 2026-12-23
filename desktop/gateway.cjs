'use strict'

const http = require('node:http')
const { createInterface } = require('node:readline')
const { createHash } = require('node:crypto')
const { pipeline } = require('node:stream')
const { InvalidRequest, parseRoute } = require('./gateway-policy.cjs')
const { download } = require('./download.cjs')
const { previewImage } = require('./chat-image.cjs')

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
function respond(upstream, res) {
  const status = upstream.statusCode
  const type = (upstream.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (status >= 300 && status < 400) {
    upstream.destroy()
    return fail(res, 502)
  }
  const empty = status === 204 || upstream.headers['content-length'] === '0'
  if (
    !empty &&
    !['text/event-stream', 'text/plain', 'application/json', 'application/octet-stream'].includes(
      type,
    ) &&
    !type.endsWith('+json')
  ) {
    upstream.destroy()
    return fail(res, status >= 400 ? status : 502)
  }
  const headers = {
    'Content-Type': (type || 'application/json') + '; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Content-Type-Options': 'nosniff',
  }
  for (const name of ['x-next-cursor', 'x-total-count', 'retry-after'])
    if (upstream.headers[name]) headers[name] = upstream.headers[name]
  res.writeHead(status, headers)
  res.flushHeaders()
  pipeline(upstream, res, () => {})
}

// The desktop server verifies renderer identity and Origin before delegating.
// A gateway belongs to one SSH connection. It never follows HTTP redirects,
// forwards browser cookies or accepts a target supplied by the renderer.
function createGateway({ origin, headers = {} }) {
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
  const active = new Set()
  let closed = false
  const track = (object) => {
    active.add(object)
    object.once('close', () => active.delete(object))
    return object
  }
  const watches = new Map()
  // Keep long-lived streams outside Chromium's small per-origin HTTP pool.
  // Each gateway owns a global stream, or one per watched directory for old servers.
  function watch(directory, notify) {
    watches.get(directory)?.destroy()
    watches.delete(directory)
    if (closed || !notify) return
    const path = directory ? '/event?' + new URLSearchParams({ directory }) : '/global/event'
    let unsupported = false
    const req = track(
      http.get(
        { ...base, path, headers: { ...credentials, accept: 'text/event-stream' } },
        (res) => {
          res.on('error', () => req.destroy())
          if (
            res.statusCode !== 200 ||
            !/^text\/event-stream\b/i.test(res.headers['content-type'] || '')
          ) {
            unsupported = [404, 405, 501].includes(res.statusCode) || res.statusCode === 200
            res.destroy()
            return
          }
          function emit(kind, data) {
            if (watches.get(directory) === req) notify(kind, data)
          }
          emit('open')
          let data = []
          const lines = createInterface({ input: res, crlfDelay: Infinity })
          lines.on('error', () => req.destroy())
          lines.on('line', (line) => {
            if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
            else if (!line && data.length) {
              emit('data', data.join('\n'))
              data = []
            }
          })
        },
      ),
    )
    watches.set(directory, req)
    req.setTimeout(90000, () => req.destroy())
    req.on('error', () => {})
    req.once('close', () => {
      if (watches.get(directory) !== req) return
      watches.delete(directory)
      if (!closed) notify(unsupported ? 'unsupported' : 'error')
    })
  }
  function close() {
    closed = true
    for (const object of active) object.destroy()
    active.clear()
    watches.clear()
  }

  async function handle(req, res) {
    if (closed) return fail(res, 503)
    try {
      const route = parseRoute(req)
      const body = req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0
      const event = route.path.endsWith('/event')
      const outgoing = track(
        http.request({
          ...base,
          method: req.method,
          path: route.remote,
          headers: {
            ...credentials,
            accept: event ? 'text/event-stream' : 'application/json',
            ...(route.path.endsWith('/connect-token') ? { 'x-opencode-ticket': '1', origin } : {}),
            ...(body && req.headers['content-type']
              ? { 'content-type': req.headers['content-type'] }
              : {}),
            ...(body && req.headers['content-length']
              ? { 'content-length': req.headers['content-length'] }
              : {}),
            ...(req.headers['last-event-id']
              ? { 'last-event-id': req.headers['last-event-id'] }
              : {}),
          },
        }),
      )
      res.once('close', () => outgoing.destroy())
      outgoing.on('error', () => fail(res, 502))
      outgoing.once('response', (response) => respond(response, res))
      req.once('error', () => outgoing.destroy())
      req.pipe(outgoing)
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
  // Only this connection's fixed loopback origin can supply file bytes.
  function readFile(url, signal) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(Error('连接已断开'))
      const request = track(http.get({ ...base, path: url, headers: credentials, signal }, resolve))
      request.setTimeout(60000, () => request.destroy(Error('下载超时')))
      request.on('error', reject)
    })
  }
  // Fixed, host-only calls through the same tunnel as the renderer. Do not
  // propagate remote error bodies, follow redirects or accept arbitrary writes.
  function pluginRequest(directory, path) {
    return new Promise((resolve, reject) => {
      const failure = Error('无法读取服务端插件状态，请检查连接和项目访问权限')
      if (
        closed ||
        !['/path', '/command', '/session/status', '/pty', '/instance/dispose'].includes(path)
      )
        return reject(failure)
      const request = track(
        http.request(
          {
            ...base,
            path: path + '?' + new URLSearchParams({ directory }),
            method: path === '/instance/dispose' ? 'POST' : 'GET',
            signal: AbortSignal.timeout(20000),
            headers: { ...credentials, accept: 'application/json' },
          },
          (res) => {
            res.on('error', () => reject(failure))
            if (res.statusCode !== 200) {
              reject(failure)
              return res.destroy()
            }
            let size = 0
            const chunks = []
            res.on('data', (chunk) => {
              size += chunk.length
              if (size > 4 * 1024 * 1024) {
                reject(failure)
                res.destroy()
              } else chunks.push(chunk)
            })
            res.on('end', () => {
              try {
                resolve(JSON.parse(Buffer.concat(chunks)))
              } catch {
                reject(failure)
              }
            })
          },
        ),
      )
      request.on('error', () => reject(failure))
      request.end()
    })
  }
  return {
    handle,
    watch,
    upgrade,
    close,
    pluginRequest,
    download: (...args) => download(readFile, ...args),
    previewImage(directory, file) {
      const signal = AbortSignal.timeout(20000)
      return previewImage((url) => readFile(url, signal), directory, file)
    },
  }
}

module.exports = { createGateway }
