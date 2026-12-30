'use strict'

const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { test } = require('node:test')
const { HostChannel } = require('../desktop/host-channel.cjs')

const python = { skip: process.platform === 'win32' || !!spawnSync('python3', ['-V']).error }
const limit = 256 * 1024

// Run the exact remote command under a local shell. No SSH or user files.
function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'align-host-')))
  const directory = path.join(home, "项目 ' $(false)")
  fs.mkdirSync(directory)
  const session = new AbortController()
  const channels = []
  const channel = new HostChannel((command, { onOutput }) => {
    const child = spawn('/bin/sh', ['-c', command], {
      cwd: home,
      env: { ...process.env, HOME: home, LC_ALL: 'C' },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    createInterface({ input: child.stdout }).on('line', onOutput)
    const closed = once(child, 'close').then(([code]) => ({ code }))
    channels.push(closed)
    return { child, closed }
  }, session.signal)
  t.after(async () => {
    session.abort()
    await Promise.all(channels)
    fs.rmSync(home, { recursive: true, force: true })
  })
  return {
    directory,
    home,
    channels,
    request: (q, signal) => channel.request({ directory, ...q }, signal),
  }
}

test(
  'host files pin paths, reject links and devices, and bound every response',
  python,
  async (t) => {
    const { directory, home, request, channels } = fixture(t)
    const read = (path) => request({ op: 'readText', path })
    const stat = (path) => request({ op: 'stat', path })
    const file = path.join(directory, '状态')
    fs.writeFileSync(file, '你好\n')
    fs.writeFileSync(path.join(home, 'info'), 'home')
    fs.symlinkSync(file, path.join(directory, 'link'))
    fs.symlinkSync(home, path.join(directory, 'other'))
    assert.deepEqual(
      await Promise.all([read(file), read('状态'), read('~/info'), read('~//info')]),
      ['你好\n', '你好\n', 'home', 'home'],
    )
    const info = await stat('状态')
    assert.equal(info.type, 'file')
    assert.equal(info.size, 7)
    assert.ok(Math.abs(info.mtimeMs - fs.statSync(file).mtimeMs) < 2)
    assert.equal((await stat('.')).type, 'directory')
    assert.equal((await stat('link')).type, 'other')
    for (const name of ['../info', 'link', 'other/info', '.', '/dev/null', 'missing']) {
      await assert.rejects(read(name), /无法读取远端文件/)
    }
    fs.writeFileSync(file, Buffer.from([255]))
    await assert.rejects(read(file), /UTF-8/)
    fs.writeFileSync(file, '\0'.repeat(limit))
    assert.equal((await read(file)).length, limit)
    fs.appendFileSync(file, '!')
    await assert.rejects(read(file), /256 KiB/)
    assert.equal(await read('~/info'), 'home')
    assert.equal(channels.length, 1)
  },
)

test('host exec isolates argv, project cwd, stdin and combined output', python, async (t) => {
  const { request, directory, home, channels } = fixture(t)
  const program = path.join(home, 'check')
  fs.writeFileSync(program, '#!/bin/sh\npwd\nprintf "%s" "$1"\ncat\necho error >&2\nexit 2\n', {
    mode: 0o700,
  })
  const text = '测试 "$(echo hi)" ; echo run'
  assert.deepEqual(await request({ op: 'exec', program: '~//check', args: [text] }), {
    code: 2,
    stdout: directory + '\n' + text,
    stderr: 'error\n',
  })
  const run = (source, signal) =>
    request({ op: 'exec', program: 'python3', args: ['-I', '-c', source] }, signal)
  await assert.rejects(
    run('import sys;sys.stdout.write("x"*160000);sys.stderr.write("x"*160000)'),
    /256 KiB/,
  )
  const controller = new AbortController()
  const slow = run('import time;time.sleep(30)', controller.signal)
  assert.equal((await run('print(42)')).stdout, '42\n')
  controller.abort()
  await assert.rejects(slow, /已取消/)
  assert.equal((await run('print(43)')).stdout, '43\n')
  assert.equal(channels.length, 1)
})

test(
  'host fetch uses direct HTTP without redirects or inherited credentials',
  python,
  async (t) => {
    const { request, channels } = fixture(t)
    const seen = []
    const server = http.createServer(async (req, res) => {
      seen.push(req.url)
      if (req.url === '/redirect') return res.writeHead(302, { Location: '/unexpected' }).end()
      if (req.url === '/large') return res.end('x'.repeat(limit + 1))
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) body += chunk
      res.end(JSON.stringify([req.method, req.headers.authorization, req.headers.cookie, body]))
    })
    server.listen(0, '127.0.0.1')
    t.after(() => server.close())
    await once(server, 'listening')
    const base = 'http://127.0.0.1:' + server.address().port
    const fetch = (suffix, init) =>
      request({ op: 'fetch', url: base + suffix, method: 'GET', headers: {}, ...init })
    assert.deepEqual(await fetch('/redirect'), { status: 302, ok: false, body: '' })
    const body = '你好\n'.repeat(8000)
    assert.deepEqual(
      await fetch('/echo?a=1', { method: 'POST', headers: { Authorization: 'example' }, body }),
      {
        status: 200,
        ok: true,
        body: JSON.stringify(['POST', 'example', null, body]),
      },
    )
    await assert.rejects(fetch('/large'), /256 KiB/)
    assert.deepEqual(seen, ['/redirect', '/echo?a=1', '/large'])
    assert.equal(channels.length, 1)
  },
)
