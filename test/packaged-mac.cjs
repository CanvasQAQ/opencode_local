const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { setTimeout: pause } = require('node:timers/promises')
const { once } = require('node:events')
const assert = require('node:assert/strict')
const { productName } = require('../package.json')
async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-local-verify-'))
  const exe = path.resolve('dist/client/mac-arm64', productName + '.app/Contents/MacOS', productName)
  const child = spawn(exe, ['--user-data-dir=' + dir], { stdio: ['ignore', 'ignore', 'inherit'] })
  try {
    for (let n = 0; n < 30; n++) {
      await pause(400)
      assert.equal(child.exitCode, null, 'Unexpected exit')
      let list
      try {
        list = execFileSync(
          '/usr/sbin/lsof',
          ['-nP', '-p', String(child.pid), '-a', '-iTCP', '-sTCP:LISTEN'],
          { encoding: 'utf8' },
        )
      } catch {
        continue
      }
      const port = list.match(/127\.0\.0\.1:(\d+) \(LISTEN\)/)?.[1]
      if (!port) continue
      assert.equal(list.split('(LISTEN)').length, 2)
      const r = await fetch('http://127.0.0.1:' + port + '/api/path')
      assert.equal(r.status, 403)
      await pause(1700)
      assert.equal(child.exitCode, null)
      console.log('✓ Packaged Mac app started, one local listener, anonymous API requests denied')
      return
    }
    throw Error('No authenticated application server')
  } finally {
    if (child.exitCode === null) {
      const done = once(child, 'exit')
      const limit = setTimeout(() => child.kill('SIGKILL'), 8000)
      child.kill()
      const [code, signal] = await done
      clearTimeout(limit)
      assert.equal(signal, null)
      assert.equal(code, 0)
      console.log('✓ Packaged app exited cleanly')
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
