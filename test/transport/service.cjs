// A disposable HTTP process launched only by the real SSH transport test.
const http = require('node:http')
const fs = require('node:fs')
const [pidFile, ...args] = process.argv.slice(2)
const port = Number(args[args.indexOf('--port') + 1])
if (!Number.isInteger(port) || port < 1) throw Error('Missing test service port')
fs.writeFileSync(pidFile, String(process.pid))
const server = http.createServer((req, res) => {
  if (req.headers.authorization) {
    res.writeHead(401)
    return res.end()
  }
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/global/health')
    return res.end(JSON.stringify({ healthy: true, version: '1.19.6' }))
  res.end(JSON.stringify({ pid: process.pid }))
})
// Readiness follows the wrapper's exit in the background-launcher case.
setTimeout(() => server.listen(port, '127.0.0.1'), 350)
