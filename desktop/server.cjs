const http = require('node:http')
const workerSource = require('./plugin-worker.cjs')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
async function startServer(getGateway, pluginAsset = () => null, pluginWorker = () => null) {
  const token = randomBytes(32).toString('hex')
  const assets = new Map(
    [
      ['/', 'index.html'],
      ['/app.css', 'app.css'],
      ['/app.js', 'app.js'],
    ].map(([route, name]) => [route, fs.readFileSync(path.join(__dirname, '../build', name))]),
  )
  let origin
  const authorized = (req) =>
    req.headers.host === origin.slice(7) &&
    req.headers['x-chamber-local'] === token &&
    (!req.headers.origin || req.headers.origin === origin)
  // Strip the local connection generation before proxying. This is also
  // required for WebSocket upgrades, which cannot set custom headers.
  function resolve(req) {
    if (!req.url.startsWith('/api/')) return
    const [raw, query] = req.url.split(/\?(.*)/s)
    const params = new URLSearchParams(query)
    const routes = params.getAll('__oc')
    if (routes.length !== 1 || !routes[0]) return
    params.delete('__oc')
    req.url = raw + (params.size ? '?' + params : '')
    return getGateway(routes[0])
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src data: blob:; connect-src 'self' " +
        origin.replace('http:', 'ws:') +
        "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    )
    if (!authorized(req)) return res.writeHead(403).end()
    const worker = /^\/plugin-worker\/([0-9a-f]{64})\.js$/.exec(req.url)
    if (worker) {
      // Never allow Worker code to load as a renderer script or document.
      if (req.method !== 'GET' || req.headers['sec-fetch-dest'] !== 'worker')
        return res.writeHead(403).end()
      const script = pluginWorker(worker[1])
      if (!script) return res.writeHead(404).end()
      return res
        .writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; connect-src 'none'; script-src 'none'; worker-src 'none'; object-src 'none'; frame-ancestors 'none'",
        })
        .end(workerSource(script))
    }
    const body = assets.get(req.url) || pluginAsset(req.url)
    if (body && req.method === 'GET')
      return res
        .writeHead(200, {
          'Content-Type':
            (req.url === '/'
              ? 'text/html'
              : req.url.endsWith('.js')
                ? 'text/javascript'
                : 'text/css') + '; charset=utf-8',
        })
        .end(body)
    if (!req.url.startsWith('/api/')) return res.writeHead(404).end()
    const gateway = resolve(req)
    if (!gateway) return res.writeHead(503).end()
    try {
      await gateway.handle(req, res)
    } catch {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    }
  })
  server.on('upgrade', (req, socket, head) => {
    const gateway = resolve(req)
    if (
      !gateway ||
      !authorized(req) ||
      req.headers.origin !== origin ||
      !req.url.startsWith('/api/')
    )
      return socket.destroy()
    Promise.resolve()
      .then(() => gateway.upgrade(req, socket, head))
      .catch(() => socket.destroy())
  })
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  )
  origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    token,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}
module.exports = { startServer }
