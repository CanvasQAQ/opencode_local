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

// Never forward Node errors, server text, headers or URLs to the connection log.
const transport = {
  ECONNREFUSED: '本机 SSH 转发端口拒绝连接',
  ECONNRESET: '服务连接被重置',
  EPIPE: '向服务写入请求时连接中断',
  ETIMEDOUT: '等待服务响应超时',
  RESPONSE_TYPE: '服务返回了不支持的内容类型',
  STREAM_CLOSED: '服务端结束了事件流',
  WS_HANDSHAKE: '终端 WebSocket 握手响应无效',
  NETWORK_ERROR: '无法通过 SSH 隧道访问服务',
}
const httpReason = { ...reason, 500: '服务内部错误', 503: '服务暂不可用，请稍后重试' }
const operations = {
  path: '项目路径',
  session: '会话',
  permission: '权限',
  question: '提问',
  agent: 'Agent',
  config: '配置',
  provider: '模型',
  file: '文件',
  pty: '终端',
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
function respond(upstream, res, problem) {
  const status = upstream.statusCode
  const type = (upstream.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (status >= 300) problem(status)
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
    if (status < 300) problem('RESPONSE_TYPE')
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
  upstream.once('error', (error) => problem(error.code))
  pipeline(upstream, res, () => {})
}

// The desktop server verifies renderer identity and Origin before delegating.
// A gateway belongs to one SSH connection. It never follows HTTP redirects,
// forwards browser cookies or accepts a target supplied by the renderer.
function createGateway({ origin, headers = {}, report = () => {} }) {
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
  function problem(stage, code, operation = '') {
    if (closed) return
    if (Number.isInteger(code)) {
      const detail =
        code >= 300 && code < 400
          ? '服务返回重定向，已拒绝跟随'
          : httpReason[code] || '服务请求失败'
      report({
        stage,
        reason: 'HTTP_' + code,
        message: operation + 'HTTP ' + code + ' · ' + detail,
      })
      return
    }
    const key = Object.hasOwn(transport, code) ? code : 'NETWORK_ERROR'
    report({ stage, reason: key, message: operation + transport[key] })
  }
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
    let unsupported = false,
      failure
    function interrupted(error) {
      failure ??= error.code || 'NETWORK_ERROR'
      req.destroy()
    }
    const req = track(
      http.get(
        { ...base, path, headers: { ...credentials, accept: 'text/event-stream' } },
        (res) => {
          res.on('error', interrupted)
          if (
            res.statusCode !== 200 ||
            !/^text\/event-stream\b/i.test(res.headers['content-type'] || '')
          ) {
            unsupported = [404, 405, 501].includes(res.statusCode) || res.statusCode === 200
            failure = res.statusCode === 200 ? 'RESPONSE_TYPE' : res.statusCode
            res.destroy()
            return
          }
          function emit(kind, data) {
            if (watches.get(directory) === req) notify(kind, data)
          }
          emit('open')
          let data = []
          const lines = createInterface({ input: res, crlfDelay: Infinity })
          lines.on('error', interrupted)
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
    req.setTimeout(90000, () => {
      failure = 'ETIMEDOUT'
      req.destroy()
    })
    req.on('error', interrupted)
    req.once('close', () => {
      if (watches.get(directory) !== req) return
      watches.delete(directory)
      if (closed) return
      if (!unsupported || directory)
        problem('events', failure || 'STREAM_CLOSED', directory ? '项目事件 · ' : '全局事件 · ')
      notify(unsupported ? 'unsupported' : 'error')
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
      let reported = false
      function failed(code) {
        if (reported || req.aborted || res.destroyed) return
        reported = true
        // Older servers can lack these routes. The renderer has fallbacks.
        const path = route.path
        if (
          ([404, 405].includes(code) && path === '/question') ||
          ([404, 405, 502, 'RESPONSE_TYPE'].includes(code) &&
            (path === '/config/providers' || path.endsWith('/connect-token')))
        )
          return
        const group = path.split('/', 2)[1]
        const label = Object.hasOwn(operations, group) ? operations[group] + ' · ' : ''
        problem(event ? 'events' : 'request', code, label)
      }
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
      outgoing.on('error', (error) => {
        failed(error.code)
        fail(res, 502)
      })
      outgoing.once('response', (response) => respond(response, res, failed))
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
    function failed(code) {
      if (!socket.destroyed) problem('terminal', code)
      reject()
    }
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
    request.on('error', (error) => failed(error.code))
    request.setTimeout(15000, () => {
      failed('ETIMEDOUT')
      request.destroy()
    })
    request.once('response', (response) => {
      response.destroy()
      failed(response.statusCode >= 300 ? response.statusCode : 'WS_HANDSHAKE')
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
        return failed('WS_HANDSHAKE')
      }
      track(peer)
      peer.setTimeout(0)
      peer.on('error', (error) => failed(error.code))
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
      const request = track(
        http.get({ ...base, path: url, headers: credentials, signal }, (res) => {
          const legacy = url.startsWith('/api/fs/read/') && [404, 405, 501].includes(res.statusCode)
          if (res.statusCode >= 300 && !legacy) problem('request', res.statusCode, '文件 · ')
          res.once('error', (error) => {
            if (error.code === 'ECONNRESET' && !timedOut && !signal?.aborted)
              problem('request', error.code, '文件 · ')
          })
          resolve(res)
        }),
      )
      let timedOut = false
      request.setTimeout(60000, () => {
        timedOut = true
        request.destroy(Error('下载超时'))
      })
      request.on('error', (error) => {
        problem('request', timedOut || signal?.aborted ? 'ETIMEDOUT' : error.code, '文件 · ')
        reject(error)
      })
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
              problem('request', res.statusCode, '项目服务 · ')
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
      request.on('error', (error) => {
        problem('request', error.code === 'ABORT_ERR' ? 'ETIMEDOUT' : error.code, '项目服务 · ')
        reject(failure)
      })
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
