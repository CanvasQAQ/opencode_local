'use strict'

const assert = require('node:assert/strict')
const { EventEmitter, once } = require('node:events')
const http = require('node:http')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { SshConnection } = require('../desktop/ssh.cjs')

const target = { host: 'example.invalid', port: 4096 }
const healthy = { healthy: true, version: '1.19.6' }
const ready =
  'debug1: Local forwarding listening on 127.0.0.1 port 57890.\r\ndebug1: channel 0: new port-listener [port listener]\r\n'

// Simulates the OpenSSH pipes and HTTP peer. Does not touch a user SSH
// configuration, bind a socket, start a server, or use a real host.
function harness(t, options = {}) {
  const launches = []
  const requests = []
  const replies = [...(options.replies || [])]
  function spawn(file, args, opts) {
    const proc = Object.assign(new EventEmitter(), {
      file,
      args,
      opts,
      stderr: new PassThrough(),
      stdout: opts.stdio[1] === 'pipe' ? new PassThrough() : null,
      stdin: opts.stdio[0] === 'pipe' ? new PassThrough() : null,
      data: '',
      stopped: false,
      kill(code = null) {
        if (proc.stopped) return
        proc.stopped = true
        proc.emit('close', code)
      },
    })
    proc.stdin?.on('data', (data) => {
      proc.data += data
    })
    proc.stdin?.on('end', () => proc.kill())
    launches.push(proc)
    process.nextTick(() => {
      if (args.includes('-G')) {
        proc.stdout.write(options.config || 'hostname example.invalid\n')
        proc.kill(0)
      } else if (args.includes('-N')) {
        if (options.forward) options.forward(proc)
        else proc.stderr.write(ready)
      } else if (options.service) options.service(proc)
    })
    return proc
  }
  t.mock.method(http, 'get', (url, config, reply) => {
    requests.push({ url, config })
    const req = new EventEmitter()
    process.nextTick(() => {
      const next = replies.shift() || { body: healthy }
      if (next.reset) {
        if (next.refused)
          launches[1].stderr.write('channel 2: open failed: connect failed: Connection refused\n')
        req.emit('error', Object.assign(Error('private'), { code: 'ECONNRESET' }))
        return
      }
      const res = Object.assign(new PassThrough(), { statusCode: next.status || 200 })
      reply(res)
      res.end(JSON.stringify(next.body))
    })
    return req
  })
  const connection = new SshConnection({ spawn, freePort: async () => 57890 })
  t.after(() => connection.disconnect())
  return { connection, launches, requests }
}

test('strict host checking, loopback-only tunnel and existing service reuse', async (t) => {
  const { connection, launches, requests } = harness(t)
  const profile = {
    ...target,
    user: 'me',
    sshPort: '2222',
    startService: true,
    username: 'alice',
    password: 'a:b',
  }
  const [a, b] = await Promise.all([connection.connect(profile), connection.connect(profile)])
  assert.equal(a, b)
  assert.equal(a.version, '1.19.6')
  assert.equal(a.origin, 'http://127.0.0.1:57890')
  assert.deepEqual(a.headers, { Authorization: 'Basic ' + Buffer.from('alice:a:b').toString('base64') })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, a.origin + '/global/health')
  assert.equal(requests[0].config.agent, false)
  assert.equal(launches.length, 2)
  const { args, opts } = launches[1]
  assert.equal(opts.shell, false)
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.ok(args.includes('ControlPath=none'))
  assert.ok(args.includes('-a'))
  assert.ok(args.includes('-N'))
  assert.ok(args.includes('127.0.0.1:57890:127.0.0.1:4096'))
  assert.deepEqual(args.slice(-6), ['-p', '2222', '-l', 'me', '--', 'example.invalid'])
  assert.ok(!args.join(' ').includes('a:b'))
  await connection.disconnect()
  assert.ok(launches.every((proc) => proc.stopped))
})

test('honor SSH alias defaults, no HTTP password required for an existing server', async (t) => {
  const { connection, launches } = harness(t)
  const { headers } = await connection.connect({ host: 'dev_alias' })
  assert.deepEqual(headers, {})
  assert.ok(!launches[1].args.includes('-p'))
  assert.ok(!launches[1].args.includes('-l'))
  let offline = 0
  connection.on('offline', () => offline++)
  await connection.disconnect()
  assert.equal(offline, 0)
})

test('reject untrusted arguments before any command or request', async (t) => {
  const { connection, launches } = harness(t)
  for (const key of ['-oProxyCommand=x', 'a b', 'u@host', 'foo;foo', 'a\n']) {
    if (key.trim() === key) await assert.rejects(connection.connect({ host: key }), /主机/)
  }
  for (const prefix of [
    '-v',
    'opencode',
    '/usr/bin/opencode',
    'env',
    'x;touch',
    'x y',
    '$(x)',
    './x',
    '../x',
    '/a/../b',
    'x\ny',
    'x/y',
    'x|x',
    'x\0',
  ]) {
    await assert.rejects(connection.connect({ ...target, startService: true, prefix }), /前缀/)
  }
  for (const patch of [
    { port: 0 },
    { sshPort: 65536 },
    { user: '-l' },
    { password: 'a\nb' },
    { username: 'a:b' },
  ])
    await assert.rejects(connection.connect({ ...target, ...patch }))
  assert.equal(launches.length, 0)
})

test('block additional forwards inherited from system or user configuration', async (t) => {
  const { connection, launches } = harness(t, { config: 'remoteforward [*]:4444 [localhost]:4096\n' })
  await assert.rejects(connection.connect(target), /额外转发/)
  assert.equal(launches.length, 1)
})

test('never send credentials to a port when SSH failed to bind it', async (t) => {
  const { connection, requests } = harness(t, {
    forward(proc) {
      proc.stderr.write(ready.split('\n')[0] + '\n')
      proc.stderr.write('bind: Address already in use. PRIVATE-BANNER\n')
      proc.kill(255)
    },
  })
  await assert.rejects(
    connection.connect({ ...target, password: 'secret' }),
    (e) => !/PRIVATE|secret/.test(e.message),
  )
  assert.equal(requests.length, 0)
})

test('reject unexpected protocol, authentication failure, redirects and resets without launching', async (t) => {
  const replies = [
    { status: 401 },
    { status: 403 },
    { status: 302 },
    { body: { healthy: true, version: '2.1.0' } },
    { body: { healthy: false } },
    { body: { healthy: true, version: '1.19.60' } },
    { reset: true },
  ]
  const { connection, launches, requests } = harness(t, { replies })
  for (const _reply of replies)
    await assert.rejects(
      connection.connect({ ...target, startService: true, prefix: 'xxx' }),
      /服务|版本|协议|端口/,
    )
  assert.equal(requests.length, replies.length)
  assert.ok(launches.every((proc) => !proc.stdin && proc.stopped))
})

test('start only after two port refusals, using a private prefix and an ephemeral password', async (t) => {
  const { connection, launches, requests } = harness(t, {
    replies: [{ reset: true, refused: true }, { reset: true, refused: true }, { body: healthy }],
  })
  const result = await connection.connect({ ...target, startService: true, prefix: '/opt/test/xxx' })
  assert.equal(launches.length, 3)
  const launcher = launches[2]
  const [program, port, user, password] = launcher.data.split('\n')
  assert.deepEqual([program, port, user], ['/opt/test/xxx', '4096', 'opencode'])
  assert.ok(password.length >= 32)
  assert.equal(
    result.headers.Authorization,
    'Basic ' + Buffer.from('opencode:' + password).toString('base64'),
  )
  assert.equal(result.headers, requests[2].config.headers)
  assert.ok(launcher.args.includes('ClearAllForwardings=yes'))
  assert.ok(
    launcher.args.at(-1).includes('"$@" opencode serve --hostname 127.0.0.1 --port "$port" --no-mdns'),
  )
  for (const proc of launches) {
    assert.ok(!proc.args.join(' ').includes(program))
    assert.ok(!proc.args.join(' ').includes(password))
  }
  await connection.disconnect()
  assert.ok(launches.every((proc) => proc.stopped))
})

test('do not retry a failed launcher with a standard binary or surface raw error text', async (t) => {
  const { connection, launches } = harness(t, {
    replies: [
      { reset: true, refused: true },
      { reset: true, refused: true },
    ],
    service(proc) {
      proc.stderr.write('private-xxx: private command failed\n')
      proc.kill(101)
    },
  })
  await assert.rejects(
    connection.connect({ ...target, startService: true, prefix: 'private-xxx' }),
    (e) => /启动入口/.test(e.message) && !/private/.test(e.message),
  )
  assert.equal(launches.length, 3)
})

test('unexpected tunnel failure emits offline once, reconnect makes a fresh tunnel', async (t) => {
  const { connection, launches } = harness(t)
  await connection.connect(target)
  const dropped = once(connection, 'offline')
  launches[1].kill(255)
  assert.deepEqual(await dropped, [])
  await connection.connect(target)
  assert.equal(launches.length, 4)
  assert.equal(launches[3].stopped, false)
})

test('disconnect cancels pending connect without emitting offline', async (t) => {
  const { connection, launches } = harness(t, { forward() {} })
  let offline = 0
  connection.on('offline', () => offline++)
  const pending = connection.connect(target)
  await new Promise((resolve) => setImmediate(resolve))
  await connection.disconnect()
  await assert.rejects(pending, /取消/)
  assert.equal(offline, 0)
  assert.ok(launches.every((proc) => proc.stopped))
})

test(
  'POSIX launch guard keeps arguments literal and releases only its child on EOF',
  { skip: process.platform === 'win32', timeout: 7000 },
  async (t) => {
    const fs = require('node:fs')
    const os = require('node:os')
    const path = require('node:path')
    const { spawn } = require('node:child_process')
    const { setTimeout: pause } = require('node:timers/promises')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-guard-'))
    const wrapper = path.join(dir, 'xxx')
    const result = path.join(dir, 'received')
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    fs.writeFileSync(
      wrapper,
      [
        '#!/bin/sh',
        'printf "%s\\n" "$@" "$OPENCODE_SERVER_USERNAME" "$OPENCODE_SERVER_PASSWORD" > received',
        'exec sleep 10',
      ].join('\n'),
      { mode: 0o700 },
    )
    const { connection, launches } = harness(t, {
      replies: [
        { reset: true, refused: true },
        { reset: true, refused: true },
      ],
    })
    const password = 'fake$(unused)\'";!*'
    await connection.connect({ ...target, startService: true, prefix: 'xxx', password })
    const launcher = launches[2]
    // Execute the same constant command under a local test shell. The mock
    // command writes arguments to an isolated, short-lived test directory.
    const shell = spawn('/bin/sh', ['-c', launcher.args.at(-1)], {
      cwd: dir,
      env: { PATH: dir + ':/bin:/usr/bin' },
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    t.after(() => shell.stdin.end())
    const closed = once(shell, 'close')
    shell.stdin.write(launcher.data)
    for (let i = 0; i < 100 && !fs.existsSync(result); i++) await pause(20)
    assert.deepEqual(fs.readFileSync(result, 'utf8').trimEnd().split('\n'), [
      'opencode',
      'serve',
      '--hostname',
      '127.0.0.1',
      '--port',
      '4096',
      '--no-mdns',
      'opencode',
      password,
    ])
    assert.equal(shell.exitCode, null)
    shell.stdin.end()
    const [code] = await closed
    assert.equal(code, 102)
  },
)
