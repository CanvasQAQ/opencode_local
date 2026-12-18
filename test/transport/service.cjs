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
setTimeout(
  () =>
    server.listen(port, '127.0.0.1', () => {
      if (!pidFile.endsWith('/auto.pid')) return
      const dir = String(process.pid)
      const uid = process.getuid()
      fs.mkdirSync(dir + '/fd', { recursive: true })
      fs.symlinkSync('socket:[123]', dir + '/fd/3')
      fs.symlinkSync('/bin/opencode', dir + '/exe')
      fs.writeFileSync(dir + '/status', 'Uid: ' + Array(4).fill(uid).join(' ') + '\n')
      fs.writeFileSync(dir + '/cmdline', ['opencode', ...args].join('\0'))
      fs.writeFileSync(
        dir + '/environ',
        'OPENCODE_LOCAL_MANAGED_PORT=' + process.env.OPENCODE_LOCAL_MANAGED_PORT,
      )
      fs.writeFileSync('auto.port', String(port))
      fs.writeFileSync(
        'net/tcp',
        'local_address\n 0: 0100007F:' +
          port.toString(16) +
          ' 0:0 0A 0:0 0:0 0 ' +
          uid +
          ' 0 123\n',
      )
    }),
  350,
)
