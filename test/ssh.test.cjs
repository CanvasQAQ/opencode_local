'use strict'

const assert = require('node:assert/strict')
const { EventEmitter, once } = require('node:events')
const http = require('node:http')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { SshConnection, ConnectionError } = require('../desktop/ssh.cjs')

const target = { host: 'example.invalid', port: 4096 }
const healthy = { healthy: true, version: '1.19.6' }
const ready =
  'debug1: Local forwarding listening on 127.0.0.1 port 57890.\r\ndebug1: channel 0: new port-listener [port listener]\r\n'

// Older Windows clients parse unknown options only after IgnoreUnknown is seen.
function legacyOptionError(args) {
  const ignored = new Set()
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== '-o') continue
    const [name, value] = args[++i].split('=')
    if (name.toLowerCase() === 'ignoreunknown')
      for (const option of value.toLowerCase().split(',')) ignored.add(option)
    if (name.toLowerCase() === 'stdinnull' && !ignored.has('stdinnull'))
      return 'Bad configuration option: stdinnull'
  }
}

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
    proc.stdin?.on('end', () => {
      if (proc.data.includes('OPENCODE_STOP') && options.control) options.control(proc)
      else if (proc.data.includes('OPENCODE_LOCAL_PORT')) {
        if (options.discover) options.discover(proc)
        else {
          proc.stdout.write('warning\nOPENCODE_LOCAL_PORT 4096\n')
          proc.kill(0)
        }
      } else proc.kill()
    })
    launches.push(proc)
    process.nextTick(() => {
      const legacyError = options.legacy && legacyOptionError(args)
      if (legacyError) {
        proc.stderr.write(legacyError + '\n')
        proc.kill(255)
        return
      }
      if (args.includes('-G')) {
        if (options.configure) return options.configure(proc)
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
      if (next.reset || next.error) {
        if (next.refused)
          launches
            .findLast((proc) => proc.args.includes('-N'))
            .stderr.write('channel 2: open failed: connect failed: Connection refused\n')
        req.emit('error', Object.assign(Error('private'), { code: next.error || 'ECONNRESET' }))
        return
      }
      const res = Object.assign(new PassThrough(), {
        statusCode: next.status || 200,
      })
      reply(res)
      res.end(JSON.stringify(next.body))
    })
    return req
  })
  const connection = new SshConnection({ spawn, freePort: options.freePort || (async () => 57890) })
  const stages = []
  connection.on('stage', (event) => stages.push(event))
  t.after(() => connection.disconnect())
  return { connection, launches, requests, stages }
}

test('strict host checking, loopback-only tunnel and existing service reuse', async (t) => {
  const { connection, launches, requests, stages } = harness(t, { legacy: true })
  const profile = {
    ...target,
    user: 'me',
    startService: true,
  }
  const [a, b] = await Promise.all([connection.connect(profile), connection.connect(profile)])
  assert.equal(a, b)
  assert.deepEqual(stages, [
    { stage: 'config' },
    { stage: 'tunnel', port: 4096 },
    { stage: 'health', port: 4096 },
    { stage: 'monitor', port: 4096 },
  ])
  assert.equal(a.version, '1.19.6')
  assert.equal(a.origin, 'http://127.0.0.1:57890')
  assert.deepEqual(a.headers, {})
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, a.origin + '/global/health')
  assert.equal(requests[0].config.agent, false)
  assert.equal(launches.length, 2)
  const { args, opts } = launches[1]
  assert.equal(opts.shell, false)
  assert.equal(opts.windowsHide, true)
  assert.ok(args.includes('StrictHostKeyChecking=yes'))
  assert.ok(args.includes('StdinNull=no'))
  assert.ok(args.indexOf('IgnoreUnknown=StdinNull') < args.indexOf('StdinNull=no'))
  assert.equal(legacyOptionError(args), undefined)
  const withoutIgnore = args.filter(
    (arg, i) =>
      arg !== 'IgnoreUnknown=StdinNull' &&
      !(arg === '-o' && args[i + 1] === 'IgnoreUnknown=StdinNull'),
  )
  assert.match(legacyOptionError(withoutIgnore), /Bad configuration option/)
  assert.match(
    legacyOptionError(['-o', 'StdinNull=no', '-o', 'IgnoreUnknown=StdinNull']),
    /Bad configuration option/,
  )
  assert.ok(args.includes('ControlPath=none'))
  assert.ok(args.includes('-a'))
  assert.ok(args.includes('-N'))
  assert.ok(args.includes('127.0.0.1:57890:127.0.0.1:4096'))
  assert.deepEqual(args.slice(-4), ['-l', 'me', '--', 'example.invalid'])
  assert.equal(opts.stdio[0], 'pipe')
  assert.equal(launches[0].opts.stdio[0], 'pipe')
  assert.ok(!args.join(' ').includes('a:b'))
  await connection.disconnect()
  assert.ok(launches.every((proc) => proc.stopped))
})

test('honor SSH alias defaults, no HTTP password required for an existing server', async (t) => {
  const { connection, launches } = harness(t)
  const { headers } = await connection.connect({ host: 'dev_alias' })
  assert.deepEqual(headers, {})
  assert.equal(launches.length, 3)
  assert.ok(launches.every(({ args }) => !args.includes('-p') && !args.includes('-l')))
  assert.ok(launches[1].args.includes('ClearAllForwardings=yes'))
  assert.match(launches[1].data, /launcher='opencode'/)
  assert.ok(launches[2].args.includes('127.0.0.1:57890:127.0.0.1:4096'))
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
  for (const patch of [{ port: 0 }, { user: '-l' }, { sshPort: 65536 }, { sshPort: '22 -o' }])
    await assert.rejects(connection.connect({ ...target, ...patch }))
  assert.equal(launches.length, 0)
})

test('block additional forwards inherited from system or user configuration', async (t) => {
  const { connection, launches } = harness(t, {
    config: 'remoteforward [*]:4444 [localhost]:4096\n',
  })
  await assert.rejects(connection.connect(target), /额外转发/)
  assert.equal(launches.length, 1)
})

test('SSH errors preserve their stage and exit status without quoting remote diagnostics', async (t) => {
  const cases = [
    ['SSH_DNS', 'ssh: Could not resolve hostname PRIVATE: unknown host'],
    ['SSH_AUTH', 'PRIVATE: Permission denied (publickey).'],
    [
      'SSH_KEY_CHANGED',
      'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.',
    ],
    ['SSH_REFUSED', 'ssh: connect to host PRIVATE port 22: Connection refused'],
    ['SSH_TIMEOUT', 'ssh: connect to host PRIVATE port 22: Operation timed out'],
    ['SSH_UNREACHABLE', 'ssh: connect to host PRIVATE port 22: No route to host'],
    ['SSH_CONFIG', 'PRIVATE: line 3: Bad configuration option: PRIVATE'],
    ['TUNNEL_CLOSED', 'PRIVATE 出错了'],
  ]
  for (const [reason, line] of cases) {
    await t.test(reason, async (t) => {
      const stage = reason === 'SSH_CONFIG' ? 'config' : 'tunnel'
      const { connection } = harness(t, {
        [stage === 'config' ? 'configure' : 'forward'](proc) {
          proc.stderr.write('PRIVATE\n' + line + '\n')
          proc.kill(255)
        },
      })
      await assert.rejects(connection.connect({ ...target, prefix: 'PRIVATE' }), (error) => {
        assert.ok(error instanceof ConnectionError)
        assert.equal(error.reason, reason)
        assert.equal(error.stage, stage)
        assert.match(error.message, /退出码 255/)
        assert.doesNotMatch(error.message, /PRIVATE|出错了/)
        return true
      })
    })
  }
})

test('discovery shows automatic launch progress and the actual launcher exit', async (t) => {
  const { connection, stages, requests } = harness(t, {
    discover(proc) {
      proc.stdout.write('PRIVATE\nOPENCODE_LOCAL_LAUNCH 42200\nOPENCODE_LOCAL_EXIT 42\n')
      proc.kill(18)
    },
  })
  await assert.rejects(connection.connect({ host: 'alias' }), {
    stage: 'launch',
    reason: 'LAUNCH_EXIT',
    message: /退出码 42/,
  })
  assert.deepEqual(stages, [
    { stage: 'config' },
    { stage: 'discovery' },
    { stage: 'launch', port: 42200 },
  ])
  assert.equal(requests.length, 0)
})

test('recoverable key warnings cannot hide an actual forwarding failure or prevent reuse', async (t) => {
  const { connection, launches } = harness(t, {
    discover(proc) {
      proc.stderr.write('Load key PRIVATE: invalid format\n')
      proc.stdout.write('OPENCODE_LOCAL_PORT 4096\n')
      proc.kill(0)
    },
    forward(proc) {
      proc.stderr.write('Load key PRIVATE: invalid format\nAuthenticated to PRIVATE.\n' + ready)
    },
  })
  await connection.connect({ host: 'alias' })
  const dropped = once(connection, 'offline')
  launches[2].stderr.write(
    'channel 2: open failed: administratively prohibited: Permission denied PRIVATE\n',
  )
  const [error] = await dropped
  assert.equal(error.reason, 'SSH_FORWARD')
  assert.equal(error.stage, 'tunnel')
  assert.doesNotMatch(error.message, /PRIVATE/)
})

test('health diagnostics distinguish HTTP, protocol, service and tunnel failures', async (t) => {
  const cases = [
    [{ status: 401, body: 'private' }, 'HEALTH_AUTH', /HTTP 401/],
    [{ status: 503, body: 'private' }, 'HEALTH_HTTP', /HTTP 503/],
    [{ body: { healthy: false } }, 'HEALTH_UNHEALTHY', /异常/],
    [{ error: 'HPE_INVALID_CONSTANT' }, 'HEALTH_PROTOCOL', /HTTP/],
    [{ reset: true }, 'HEALTH_RESET', /重置/],
    [{ reset: true, refused: true }, 'SERVICE_REFUSED', /远端/],
    [{ error: 'ECONNREFUSED' }, 'TUNNEL_REFUSED', /本机/],
  ]
  const { connection } = harness(t, { replies: cases.map(([reply]) => reply) })
  for (const [, reason, message] of cases) {
    await assert.rejects(connection.connect({ ...target, startService: false }), {
      stage: 'health',
      reason,
      message,
    })
  }
})

test('only three consecutive failed probes disconnect, preserving the last failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { connection, stages } = harness(t, {
    replies: [
      { body: healthy },
      { status: 503 },
      { body: healthy },
      { status: 500 },
      { reset: true },
      { status: 403, body: 'private' },
    ],
  })
  const errors = []
  connection.on('offline', (error) => errors.push(error))
  await connection.connect(target)
  for (let i = 0; i < 5; i++) {
    assert.equal(errors.length, 0)
    t.mock.timers.tick(8000)
    await new Promise(setImmediate)
  }
  assert.equal(errors.length, 1)
  assert.equal(errors[0].stage, 'monitor')
  assert.equal(errors[0].reason, 'HEALTH_AUTH')
  assert.match(errors[0].message, /连续 3 次.*HTTP 403/)
  assert.doesNotMatch(errors[0].message, /private/)
  assert.equal(stages.length, 4)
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
    { body: { healthy: true, version: '1.invalid' } },
    { reset: true },
  ]
  const { connection, launches, requests } = harness(t, { replies })
  for (const _reply of replies)
    await assert.rejects(
      connection.connect({ ...target, startService: true, prefix: 'xxx' }),
      /服务|版本|协议|端口/,
    )
  assert.equal(requests.length, replies.length)
  assert.ok(launches.every((proc) => proc.stopped))
})

test('start only after two port refusals, passing launcher arguments through open stdin without HTTP auth', async (t) => {
  const { connection, launches, requests } = harness(t, {
    replies: [{ reset: true, refused: true }, { reset: true, refused: true }, { body: healthy }],
  })
  const result = await connection.connect({
    ...target,
    prefix: '/opt/test/xxx',
  })
  assert.equal(launches.length, 3)
  const launcher = launches[2]
  assert.equal(launcher.args.at(-1), 'sh -s')
  assert.ok(launcher.data.startsWith("launcher='/opt/test/xxx'\nport=4096\n"))
  assert.ok(launcher.data.includes('"$@" serve --hostname 127.0.0.1 --port "$port" --no-mdns'))
  assert.equal(launcher.stdin.writableEnded, false)
  assert.deepEqual(result.headers, {})
  assert.ok(requests.every(({ config }) => !config.headers.Authorization))
  assert.ok(!launcher.data.includes('OPENCODE_SERVER_PASSWORD'))
  assert.ok(launcher.args.includes('ClearAllForwardings=yes'))
  assert.ok(launches.every((proc) => !proc.args.join(' ').includes('/opt/test/xxx')))
  await connection.disconnect()
  assert.ok(launches.every((proc) => proc.stopped))
})

test('launcher exit 102 keeps polling readiness and preserves the forwarding connection', async (t) => {
  const { connection, launches, requests } = harness(t, {
    replies: [
      { reset: true, refused: true },
      { reset: true, refused: true },
      { reset: true, refused: true },
      { body: healthy },
    ],
    service(proc) {
      proc.kill(102)
    },
  })
  let offline = 0
  connection.on('offline', () => offline++)
  await connection.connect({ ...target, prefix: 'test-launcher' })
  assert.equal(requests.length, 4)
  assert.equal(launches[1].stopped, false)
  assert.equal(offline, 0)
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
    connection.connect({
      ...target,
      startService: true,
      prefix: 'private-xxx',
    }),
    (e) => /启动入口/.test(e.message) && !/private/.test(e.message),
  )
  assert.equal(launches.length, 3)
})

test('stop replaces the tunnel, silences retries and never depends on HTTP', async (t) => {
  const { connection, requests, launches } = harness(t, { control: (proc) => proc.kill(0) })
  let offline = 0
  connection.on('offline', () => offline++)
  await connection.connect(target)
  await connection.stopService(target)
  const control = launches.at(-1)
  assert.equal(control.args.at(-1), 'sh -s')
  assert.ok(control.args.includes('ClearAllForwardings=yes'))
  assert.match(control.data, /exec python3 -I - <<'OPENCODE_STOP'/)
  assert.match(control.data, /\nport = 4096\n/)
  assert.ok(!control.data.includes('launcher='))
  assert.equal(requests.length, 1)
  assert.ok(launches.every((p) => p.stopped))
  assert.equal(offline, 0)
  await connection.connect(target)
  assert.equal(requests.length, 2)
})

test('restart preflights the launcher, even when auto-start is off, before touching the service', async (t) => {
  const { connection, requests, launches } = harness(t, { control: (proc) => proc.kill(101) })
  for (const prefix of ['bad;input', '../bin', 'x\ny'])
    await assert.rejects(
      connection.stopService({ ...target, prefix, startService: false }, true),
      /前缀/,
    )
  assert.equal(launches.length, 0)
  await assert.rejects(
    connection.stopService({ ...target, prefix: 'my-launcher', startService: false }, true),
    /启动入口/,
  )
  assert.equal(launches.length, 2)
  assert.ok(launches[0].args.includes('-G'))
  const proc = launches[1]
  assert.match(proc.data, /launcher='my-launcher'[\s\S]+command -v "\$launcher"[\s\S]+exec python3/)
  assert.ok(!proc.args.join(' ').includes('my-launcher'))
  assert.equal(requests.length, 0)
})

test('offline control handles absent and unrelated listeners, and disconnect cancels control', async (t) => {
  const { connection, requests, launches } = harness(t, {
    control(proc) {
      if (launches.length === 1) proc.kill(10)
      if (launches.length === 2) proc.kill(11)
    },
  })
  await connection.stopService(target)
  await assert.rejects(connection.stopService(target), /无法确认/)
  const pending = connection.stopService(target)
  await new Promise((resolve) => setImmediate(resolve))
  await connection.disconnect()
  await assert.rejects(pending, /取消/)
  assert.ok(launches.every((p) => p.stopped))
  assert.equal(requests.length, 0)
})

test('unexpected tunnel failure emits offline once, reconnect makes a fresh tunnel', async (t) => {
  const { connection, launches } = harness(t)
  await connection.connect(target)
  const dropped = once(connection, 'offline')
  launches[1].kill(255)
  const [error] = await dropped
  assert.ok(error instanceof ConnectionError)
  assert.equal(error.reason, 'TUNNEL_CLOSED')
  assert.equal(error.stage, 'tunnel')
  assert.match(error.message, /退出码 255/)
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
  'POSIX server survives stdin EOF and SSH shell loss, with login PATH and fallback',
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
    const servicePIDs = []
    t.after(() => {
      for (const pid of servicePIDs) {
        try {
          process.kill(pid, 'SIGTERM')
        } catch {}
      }
      fs.rmSync(dir, { recursive: true, force: true })
    })
    fs.writeFileSync(
      wrapper,
      [
        '#!/bin/sh',
        'printf "%s\\n" "$@" > received',
        'printf "%s\\n" "$$" > service-pid',
        'exec sleep 30',
      ].join('\n'),
      { mode: 0o700 },
    )
    const { connection, launches } = harness(t, {
      replies: [
        { reset: true, refused: true },
        { reset: true, refused: true },
      ],
    })
    await connection.connect({ ...target, prefix: 'xxx' })
    const launcher = launches[2]
    // Execute the same constant command under a local test shell. The mock
    // command writes arguments to an isolated, short-lived test directory.
    const loginShell = path.join(dir, 'login-shell')
    fs.writeFileSync(
      loginShell,
      '#!/bin/sh\nprintf "%s\\n" "$@" > login-args\nprintf "%s\\n" "' + dir + ':/bin:/usr/bin"\n',
      { mode: 0o700 },
    )
    const shell = spawn('/bin/sh', ['-s'], {
      cwd: dir,
      env: { PATH: '/bin:/usr/bin', SHELL: loginShell },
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
    ])
    assert.match(fs.readFileSync(path.join(dir, 'login-args'), 'utf8'), /^-lc\nprintf/)
    assert.equal(shell.exitCode, null)
    const servicePID = Number(fs.readFileSync(path.join(dir, 'service-pid'), 'utf8'))
    servicePIDs.push(servicePID)
    shell.stdin.end()
    await pause(100)
    assert.equal(shell.exitCode, null)
    assert.doesNotThrow(() => process.kill(servicePID, 0))
    shell.kill('SIGHUP')
    await closed
    assert.doesNotThrow(() => process.kill(servicePID, 0))

    // A failing login shell must not replace an otherwise usable SSH PATH.
    fs.writeFileSync(loginShell, '#!/bin/sh\nprintf "startup failed\\n"\nexit 1\n', { mode: 0o700 })
    fs.unlinkSync(result)
    const fallback = spawn('/bin/sh', ['-s'], {
      cwd: dir,
      env: { PATH: dir + ':/bin:/usr/bin', SHELL: loginShell },
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    t.after(() => fallback.stdin.end())
    const fallbackClosed = once(fallback, 'close')
    fallback.stdin.write(launcher.data)
    for (let i = 0; i < 100 && !fs.existsSync(result); i++) await pause(20)
    assert.ok(fs.existsSync(result))
    assert.equal(fallback.exitCode, null)
    const fallbackPID = Number(fs.readFileSync(path.join(dir, 'service-pid'), 'utf8'))
    servicePIDs.push(fallbackPID)
    fallback.stdin.end()
    await pause(100)
    assert.equal(fallback.exitCode, null)
    fallback.kill('SIGTERM')
    await fallbackClosed
    assert.doesNotThrow(() => process.kill(fallbackPID, 0))
  },
)

test(
  'POSIX launcher may exit 102 while its detached service remains running',
  { skip: process.platform === 'win32', timeout: 6000 },
  async (t) => {
    const fs = require('node:fs')
    const os = require('node:os')
    const path = require('node:path')
    const { spawn } = require('node:child_process')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-detached-'))
    const wrapper = path.join(dir, 'launcher')
    let childPID
    t.after(() => {
      if (childPID) {
        try {
          process.kill(childPID, 'SIGTERM')
        } catch {}
      }
      fs.rmSync(dir, { recursive: true, force: true })
    })
    fs.writeFileSync(wrapper, '#!/bin/sh\nsleep 20 &\nprintf "%s\\n" "$!" > detached\nexit 102\n', {
      mode: 0o700,
    })
    const { connection, launches } = harness(t, {
      replies: [
        { reset: true, refused: true },
        { reset: true, refused: true },
      ],
    })
    await connection.connect({ ...target, prefix: wrapper })
    const shell = spawn('/bin/sh', ['-s'], {
      cwd: dir,
      env: { PATH: '/bin:/usr/bin' },
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    t.after(() => shell.kill())
    const closed = once(shell, 'close')
    shell.stdin.write(launches[2].data)
    const [code] = await closed
    assert.equal(code, 102)
    childPID = Number(fs.readFileSync(path.join(dir, 'detached'), 'utf8'))
    assert.ok(childPID > 0)
    assert.doesNotThrow(() => process.kill(childPID, 0))
  },
)

test('accepts compatible 1.x releases and builds', async (t) => {
  for (const version of ['1.18.0', '1.19.60', 'v1.22.1-beta.3']) {
    await t.test(version, async (t) => {
      const { connection } = harness(t, { replies: [{ body: { healthy: true, version } }] })
      assert.equal((await connection.connect(target)).version, version)
    })
  }
})

test('automatic discovery, override, reconnect and service control keep the three ports separate', async (t) => {
  const { connection, launches, requests } = harness(t, {
    discover(proc) {
      proc.stdout.write('some banner\nOPENCODE_LOCAL_PORT 32783\n')
      proc.kill(0)
    },
    control: (proc) => proc.kill(0),
  })
  const profile = { host: 'dev', user: 'alice', sshPort: '2222', port: '', startService: false }
  const result = await connection.connect(profile)
  assert.equal(result.port, 32783)
  assert.equal(requests[0].url, 'http://127.0.0.1:57890/global/health')
  assert.ok(launches[2].args.includes('127.0.0.1:57890:127.0.0.1:32783'))
  assert.match(launches[1].data, /launch = ""/)
  const offline = once(connection, 'offline')
  launches[2].kill(255)
  await offline
  const saved = { ...profile, port: result.port, autoPort: true }
  await connection.connect(saved)
  assert.match(launches[4].data, /port = 32783/)
  await connection.stopService(saved, true)
  assert.match(launches.at(-1).data, /launcher='opencode'[\s\S]*port = 32783/)
  assert.ok(
    launches.every(
      ({ args }) =>
        args[args.indexOf('-p') + 1] === '2222' &&
        args[args.indexOf('-l') + 1] === 'alice' &&
        args.includes('StrictHostKeyChecking=yes'),
    ),
  )
  await assert.rejects(connection.stopService({ host: 'dev' }), /指定服务端口/)
})

test('never retry or launch after discovery reports ambiguity, SSH failure, invalid output or HTTP auth', async (t) => {
  for (const [code, output, msg] of [
    [0, 'OPENCODE_LOCAL_PORT 65536', /端口/],
    [0, 'OPENCODE_LOCAL_PORT 4096\nOPENCODE_LOCAL_PORT 1234', /端口/],
    [12, '', /用户/],
    [16, '', /自动启动/],
    [17, '', /多个/],
    [127, '', /python3/],
    [255, '', /SSH/],
  ])
    await t.test('exit ' + code, async (t) => {
      const { connection, launches, requests } = harness(t, {
        discover(proc) {
          proc.stdout.write('PRIVATE\n' + output + '\n')
          proc.kill(code)
        },
      })
      await assert.rejects(
        connection.connect({ host: 'alias' }),
        (error) => msg.test(error.message) && !error.message.includes('PRIVATE'),
      )
      assert.equal(launches.length, 2)
      assert.equal(requests.length, 0)
    })
  const { connection, launches, requests } = harness(t, { replies: [{ status: 401 }] })
  await assert.rejects(connection.connect({ host: 'alias' }), /访问认证/)
  assert.equal(launches.length, 3)
  assert.equal(requests.length, 1)
  assert.ok(launches.every((p) => p.stopped))
})

test('retry one local bind race without sending requests to the occupied local port', async (t) => {
  let local = 57888
  const { connection, launches, requests } = harness(t, {
    freePort: async () => ++local,
    forward(proc) {
      if (local === 57890) return proc.stderr.write(ready)
      proc.stderr.write('bind [127.0.0.1]:57889: Address already in use\n')
      proc.kill(255)
    },
  })
  await connection.connect(target)
  assert.equal(launches.length, 3)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'http://127.0.0.1:57890/global/health')
})

test('a newly started service may reset before readiness, but HTTP authentication never triggers retries', async (t) => {
  const { connection, requests, launches } = harness(t, {
    discover(proc) {
      proc.stdout.write('OPENCODE_LOCAL_PORT 40212 started\n')
      proc.kill(0)
    },
    replies: [{ reset: true }, { body: healthy }, { status: 401 }],
  })
  assert.equal((await connection.connect({ host: 'dev' })).port, 40212)
  await connection.disconnect()
  await assert.rejects(connection.connect({ host: 'dev' }), /访问认证/)
  assert.equal(requests.length, 3)
  assert.equal(launches.length, 6)
})
