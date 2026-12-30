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
      if (next.hang || next.delay) {
        config.signal.addEventListener('abort', () => req.emit('error', config.signal.reason))
        if (next.hang === 'headers') return
      }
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
        headers: { 'content-type': 'application/json' },
      })
      if (next.delay)
        return setTimeout(() => {
          if (config.signal.aborted) return
          reply(res)
          res.end(JSON.stringify(healthy))
        }, next.delay)
      reply(res)
      if (next.hang === 'body') return
      res.end(JSON.stringify(next.body))
    })
    return req
  })
  const connection = new SshConnection({
    spawn,
    freePort: options.freePort || (async () => 57890),
    connectionTimeout: options.connectionTimeout,
  })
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
  for (const config of [
    'localforward [127.0.0.1]:4096 [localhost]:4096\n',
    'remoteforward [*]:4444 [localhost]:4096\n',
    'dynamicforward [localhost]:1080\n',
  ])
    await t.test(config.split(' ')[0], async (t) => {
      const { connection, launches, requests } = harness(t, { config })
      await assert.rejects(connection.connect(target), {
        stage: 'config',
        reason: 'SSH_EXTRA_FORWARD',
        message: /额外转发/,
      })
      assert.equal(launches.length, 1)
      assert.ok(launches[0].args.includes('-G'))
      assert.equal(requests.length, 0)
    })
})

test('failed SSH config pipe cannot silently permit a tunnel', async (t) => {
  const { connection, launches, requests } = harness(t, {
    configure(proc) {
      proc.stdout.emit('error', Error('PRIVATE'))
      proc.kill(0)
    },
  })
  await assert.rejects(connection.connect(target), {
    stage: 'config',
    reason: 'SSH_PIPE',
    message: /SSH 输出/,
  })
  assert.equal(launches.length, 1)
  assert.equal(requests.length, 0)
})

test('tunnel pipe errors report offline once and ignore errors after disconnect', async (t) => {
  const { connection, launches } = harness(t)
  const errors = []
  connection.on('offline', (error) => errors.push(error))
  await connection.connect(target)
  const pipe = launches[1].stderr
  pipe.emit('error', Error('PRIVATE'))
  pipe.emit('error', Error('PRIVATE'))
  await new Promise(setImmediate)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].stage, 'tunnel')
  assert.equal(errors[0].reason, 'SSH_PIPE')
  assert.doesNotMatch(errors[0].message, /PRIVATE/)
  assert.ok(launches[1].stopped)
  await connection.connect(target)
  await connection.disconnect()
  launches[3].stderr.emit('error', Error('PRIVATE'))
  await new Promise(setImmediate)
  assert.equal(errors.length, 1)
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
        assert.equal(error.exitCode, 255)
        assert.doesNotMatch(error.message, /PRIVATE|出错了|退出码/)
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
    exitCode: 42,
    message: /启动程序异常退出/,
  })
  assert.deepEqual(stages, [
    { stage: 'config' },
    { stage: 'discovery' },
    { stage: 'launch', port: 42200 },
  ])
  assert.equal(requests.length, 0)
})

test('managed recovery stays distinct from a normal resume in the discovery script', async (t) => {
  const { connection, launches } = harness(t)
  for (const [resume, mode] of [
    ['managed', '"managed"'],
    [true, 'True'],
    [false, 'False'],
  ]) {
    await connection.connect({ ...target, autoPort: true, startService: false, resume })
    assert.ok(launches.at(-2).data.includes('discover(port, True, ' + mode + ')'))
    await connection.disconnect()
  }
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
  const events = []
  connection.on('diagnostic', (event) => events.push(event))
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
  assert.deepEqual(
    events.map((event) => event.reason),
    ['HEALTH_HTTP', undefined, 'HEALTH_HTTP', 'HEALTH_RESET'],
  )
  assert.ok(
    events.every((event) => event.stage === 'monitor' && event.request === 'GET /global/health'),
  )
  assert.match(events[0].hint, /保留连接/)
  assert.match(events[1].message, /恢复响应/)
  assert.match(errors[0].message, /连续 3 次.*HTTP 403/)
  assert.doesNotMatch(errors[0].message, /private/)
  assert.equal(stages.length, 4)
})

test('monitor never starts a second service after persistent remote refusals', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const refused = { reset: true, refused: true }
  const { connection, launches, requests } = harness(t, {
    replies: [{ body: healthy }, refused, refused, refused],
  })
  const errors = []
  connection.on('offline', (error) => errors.push(error))
  await connection.connect({ ...target, startService: true })
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(8000)
    await new Promise(setImmediate)
  }
  assert.equal(errors.length, 1)
  assert.equal(errors[0].reason, 'SERVICE_REFUSED')
  assert.equal(errors[0].stage, 'monitor')
  assert.equal(launches.length, 2)
  assert.equal(requests.length, 4)
})

test('bind conflicts exhaust bounded retries without probing any occupied port', async (t) => {
  let local = 57889
  const { connection, requests, launches } = harness(t, {
    freePort: async () => ++local,
    forward(proc) {
      proc.stderr.write(ready.split('\n')[0].replace('57890', local) + '\n')
      if (local === 57890)
        proc.stderr.write('bind: Only one usage of each socket address is normally permitted.\n')
      else proc.stderr.write('bind: Address already in use. PRIVATE-BANNER\n')
      proc.stderr.write('Local port forwarding failed\n')
      proc.stderr.write('debug1: Entering interactive session.\n')
      setImmediate(() => proc.kill(255))
    },
  })
  await assert.rejects(connection.connect({ ...target, password: 'secret' }), (error) => {
    assert.equal(error.reason, 'TUNNEL_IN_USE')
    assert.equal(error.stage, 'tunnel')
    assert.doesNotMatch(error.message, /PRIVATE|secret/)
    return true
  })
  assert.equal(launches.filter((proc) => proc.args.includes('-N')).length, 3)
  assert.ok(launches.every((proc) => proc.stopped))
  assert.equal(requests.length, 0)
})

test('permission denied on local bind is not an SSH login failure or a conflict', async (t) => {
  const { connection, requests, launches } = harness(t, {
    forward(proc) {
      proc.stderr.write('bind: Permission denied\n')
      proc.kill(255)
    },
  })
  await assert.rejects(connection.connect(target), { stage: 'tunnel', reason: 'TUNNEL_BIND' })
  assert.equal(launches.length, 2)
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
    await assert.rejects(connection.stopService({ ...target, prefix, startService: false }, true), {
      stopUnsent: true,
      message: /前缀/,
    })
  assert.equal(launches.length, 0)
  await assert.rejects(
    connection.stopService({ ...target, prefix: 'my-launcher', startService: false }, true),
    { stopUnsent: true, message: /启动入口/ },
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
  await assert.rejects(connection.stopService(target), {
    stage: 'stop',
    reason: 'STOP_CHECK_FAILED',
    stopUnsent: false,
    message: /无法确认.*4096/,
    exitCode: 11,
  })
  const pending = connection.stopService(target)
  await new Promise((resolve) => setImmediate(resolve))
  await connection.disconnect()
  await assert.rejects(pending, { stopUnsent: false, message: /取消/ })
  assert.ok(launches.every((p) => p.stopped))
  assert.equal(requests.length, 0)
})

test('stop distinguishes a failed preflight from uncertain or delivered signals', async (t) => {
  const outcomes = [
    ['OPENCODE_LOCAL_CHECK LISTENER_CHANGED 4096 TERM', 15],
    ['OPENCODE_LOCAL_CHECK PORT_REUSED 4096 KILL', 15],
    ['OPENCODE_LOCAL_CHECK NOT_OPENCODE 41234 NONE', 11],
    ['OPENCODE_LOCAL_CHECK NOT_OPENCODE 4096 NONE', 255],
    ['', 13],
  ]
  let index = 0
  const { connection, launches } = harness(t, {
    config: 'localforward [127.0.0.1]:4096 [localhost]:4096\n',
    control(proc) {
      const [line, code] = outcomes[index++]
      proc.stdout.write(line + '\n')
      proc.kill(code)
    },
  })
  await assert.rejects(connection.stopService(target, true), {
    reason: 'SSH_EXTRA_FORWARD',
    stopUnsent: true,
  })
  assert.equal(launches.length, 1)
  for (const [, exitCode] of outcomes)
    await assert.rejects(connection.stopService(target), { stopUnsent: false, exitCode })
})

test('missing remote python prevents sending any stop signal', async (t) => {
  for (const code of [126, 127]) {
    const { connection } = harness(t, { control: (proc) => proc.kill(code) })
    await assert.rejects(connection.stopService(target), { stopUnsent: true, exitCode: code })
  }
})

test('stop and discovery describe the checked port without copying remote output', async (t) => {
  const { connection, requests } = harness(t, {
    control(proc) {
      proc.stdout.write('PRIVATE\nOPENCODE_LOCAL_CHECK NOT_OPEN')
      proc.stdout.write('CODE 4096 NONE\r\nPRIVATE\n')
      proc.kill(11)
    },
    discover(proc) {
      proc.stdout.write('PRIVATE\nOPENCODE_LOCAL_CHECK PORT_MISMATCH 41234 NONE 42000\n')
      proc.kill(11)
    },
  })
  await assert.rejects(connection.stopService(target, true), (error) => {
    assert.ok(error instanceof ConnectionError)
    assert.equal(error.stage, 'stop')
    assert.equal(error.reason, 'STOP_NOT_OPENCODE')
    assert.equal(error.stopUnsent, true)
    assert.equal(error.exitCode, 11)
    assert.equal(error.port, 4096)
    assert.match(error.message, /4096.*OpenCode.*未发送停止请求/)
    assert.match(error.hint, /核对/)
    assert.match(error.detail, /启动方式/)
    assert.doesNotMatch(error.message + error.hint + error.detail, /PRIVATE|退出码/)
    return true
  })
  await assert.rejects(connection.connect({ ...target, autoPort: true }), (error) => {
    assert.equal(error.stage, 'discovery')
    assert.equal(error.reason, 'DISCOVERY_PORT_MISMATCH')
    assert.equal(error.exitCode, 11)
    assert.equal(error.port, 41234)
    assert.match(error.message, /41234.*42000/)
    assert.match(error.hint, /高级设置/)
    assert.doesNotMatch(error.message + error.hint + error.detail, /PRIVATE|退出码|停止/)
    return true
  })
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
  assert.equal(error.exitCode, 255)
  assert.doesNotMatch(error.message, /退出码/)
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
  { skip: process.platform === 'win32', timeout: 14000 },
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
    // The wrapper writes its arguments before its PID. Wait for both writes
    // and distinguish the fallback process from the previous invocation.
    async function waitForService(shell) {
      const marker = path.join(dir, 'service-pid')
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        assert.equal(shell.exitCode, null, 'launcher exited before the service was ready')
        if (fs.existsSync(marker)) {
          const pid = Number(fs.readFileSync(marker, 'utf8'))
          if (Number.isSafeInteger(pid) && pid > 1 && !servicePIDs.includes(pid)) {
            servicePIDs.push(pid)
            return pid
          }
        }
        await pause(20)
      }
      assert.fail('timed out waiting for the mock service PID')
    }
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
    const servicePID = await waitForService(shell)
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
    const fallbackPID = await waitForService(fallback)
    assert.ok(fs.existsSync(result))
    assert.equal(fallback.exitCode, null)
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
  const events = []
  connection.on('diagnostic', (event) => events.push(event))
  await connection.connect(target)
  assert.deepEqual(
    events.map((event) => event.reason),
    ['TUNNEL_IN_USE'],
  )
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

function slowNetwork(t, replies, connectionTimeout) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const deadlines = []
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    deadlines.push(ms)
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException('', 'TimeoutError')), ms)
    return controller.signal
  })
  const simulated = harness(t, { replies, connectionTimeout })
  const diagnostics = []
  simulated.connection.on('diagnostic', (event) => diagnostics.push(event))
  async function tick(ms) {
    await new Promise(setImmediate)
    t.mock.timers.tick(ms)
    await new Promise(setImmediate)
  }
  return { ...simulated, tick, deadlines, diagnostics }
}

test('a healthy server can take longer than 4.5 seconds without a retry', async (t) => {
  const { connection, launches, requests, deadlines, tick, diagnostics } = slowNetwork(t, [
    { delay: 7000 },
  ])
  const result = connection.connect(target)
  await tick(7000)
  assert.equal((await result).version, healthy.version)
  assert.deepEqual(deadlines, [30000])
  assert.equal(requests.length, 1)
  assert.equal(diagnostics.length, 0)
  assert.ok(launches[1].args.includes('ConnectTimeout=30'))
})

test('a timeout retries only the status GET and uses the current preference for subsequent checks', async (t) => {
  let wait = 60
  const { connection, requests, deadlines, tick, diagnostics, launches } = slowNetwork(
    t,
    [{ hang: 'headers' }],
    () => wait,
  )
  const result = connection.connect(target)
  await tick(60000)
  await result
  assert.deepEqual(deadlines, [60000, 60000])
  assert.ok(launches[1].args.includes('ConnectTimeout=60'))
  assert.equal(launches.length, 2)
  assert.ok(requests.every((req) => req.url.endsWith('/global/health')))
  assert.equal(diagnostics[0].reason, 'HEALTH_TIMEOUT')
  assert.match(diagnostics[0].message, /60 秒.*未收到.*再查询/)
  assert.match(diagnostics[0].hint, /不会重复启动/)
  wait = 120
  await tick(8000)
  assert.deepEqual(deadlines, [60000, 60000, 120000])
})

test('two slow checks report incomplete headers vs body without sending a launch command', async (t) => {
  const { connection, requests, tick, diagnostics, launches } = slowNetwork(t, [
    { hang: 'headers' },
    { hang: 'body' },
  ])
  const failure = assert.rejects(connection.connect(target), {
    stage: 'health',
    reason: 'HEALTH_TIMEOUT',
    message: /30 秒.*未收完/,
    request: 'GET /global/health',
    detail: /HTTP 200/,
    hint: /连接等待时间/,
  })
  await tick(30000)
  await tick(30000)
  await failure
  assert.equal(diagnostics.length, 1)
  assert.equal(requests.length, 2)
  assert.equal(launches.length, 2)
})

test('cancel and resume do not add any slow-network retries', async (t) => {
  const { connection, requests, tick, diagnostics } = slowNetwork(t, [
    { hang: 'headers' },
    { hang: 'body' },
  ])
  const cancelled = assert.rejects(connection.connect(target), { reason: 'CANCELLED' })
  await tick(5000)
  await connection.disconnect()
  await cancelled
  const reconnect = assert.rejects(connection.connect({ ...target, resume: true }), {
    reason: 'HEALTH_TIMEOUT',
  })
  await tick(30000)
  await reconnect
  assert.equal(requests.length, 2)
  assert.equal(diagnostics.length, 0)
})

test('HTTP 500 on health retains a safe cause without retries or startup', async (t) => {
  const { connection, launches, requests } = harness(t, {
    replies: [{ status: 500, body: { error: { code: 'EACCES', message: 'PRIVATE' } } }],
  })
  await assert.rejects(connection.connect(target), (error) => {
    assert.match(error.message, /SSH 已连通.*HTTP 500/)
    assert.equal(error.request, 'GET /global/health')
    assert.match(error.detail, /权限不足/)
    assert.doesNotMatch(JSON.stringify(error), /PRIVATE/)
    return true
  })
  assert.equal(requests.length, 1)
  assert.equal(launches.length, 2)
})

const hostRead = { directory: '/project', op: 'readText', path: 'private.json' }
const hostFrames = (proc) =>
  proc.data
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))

test('host requests share a lazy SSH child, with bounded independent replies and slots', async (t) => {
  const { connection, launches, requests } = harness(t)
  await assert.rejects(connection.hostRequest(hostRead), /请先连接/)
  await connection.connect({ ...target, user: 'me', sshPort: 2022 })
  assert.equal(launches.length, 2)
  const controller = new AbortController()
  const cancelled = connection.hostRequest(hostRead, controller.signal)
  controller.abort()
  await assert.rejects(cancelled, /已取消/)
  const pending = Array.from({ length: 4 }, () => connection.hostRequest(hostRead))
  await assert.rejects(connection.hostRequest(hostRead), /请求过多/)
  const proc = launches[2]
  assert.ok(proc.args.includes('ClearAllForwardings=yes'))
  assert.ok(proc.args.includes('StrictHostKeyChecking=yes'))
  assert.deepEqual(proc.args.slice(-7, -1), ['-p', '2022', '-l', 'me', '--', target.host])
  assert.match(proc.args.at(-1), /^exec python3 -I /)
  assert.ok(!proc.args.at(-1).includes('private.json'))
  assert.equal(proc.data, '')
  proc.stdout.write('Welcome\nALIGN_HOST_READY\n')
  const frames = hostFrames(proc)
  assert.equal(frames.length, 4)
  assert.ok(frames.every(({ request }) => request.path === hostRead.path))
  for (const { id } of frames.toReversed())
    proc.stdout.write(JSON.stringify({ id, result: String(id) }) + '\n')
  assert.deepEqual(
    await Promise.all(pending),
    frames.map(({ id }) => String(id)),
  )
  // Exceed the per-line budget cumulatively with fragmented replies.
  for (let i = 0; i < 7; i++) {
    const next = connection.hostRequest(hostRead)
    const { id } = hostFrames(proc).at(-1)
    const result = 'x'.repeat(256 * 1024)
    const line = JSON.stringify({ id, result }) + '\n'
    for (let offset = 0; offset < line.length; offset += 16384)
      proc.stdout.write(line.slice(offset, offset + 16384))
    assert.equal(await next, result)
  }
  const pendingStop = connection.hostRequest(hostRead)
  assert.equal(launches.length, 3)
  assert.equal(requests.length, 1)
  await connection.disconnect()
  await assert.rejects(pendingStop, /已取消/)
  assert.ok(proc.stopped)
})

test('host timeout cancels one job; channel failure backs off without replaying exec', async (t) => {
  const { connection, launches } = harness(t)
  await connection.connect(target)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const first = connection.hostRequest(hostRead)
  const proc = launches[2]
  proc.stdout.write('ALIGN_HOST_READY\n')
  const { id } = hostFrames(proc)[0]
  t.mock.timers.tick(10000)
  await assert.rejects(first, /超时/)
  assert.deepEqual(hostFrames(proc).at(-1), { cancel: id })
  proc.stdout.write(JSON.stringify({ id, error: 'cancelled' }) + '\n')
  const exec = connection.hostRequest({
    directory: '/project',
    op: 'exec',
    program: 'example',
    args: [],
  })
  assert.equal(hostFrames(proc).at(-1).request.op, 'exec')
  proc.kill(255)
  await assert.rejects(exec, /通道已中断/)
  await assert.rejects(connection.hostRequest(hostRead), /稍后重试/)
  t.mock.timers.tick(3000)
  assert.equal(launches.length, 3)
  const next = connection.hostRequest(hostRead)
  const replacement = launches[3]
  replacement.stdout.write('ALIGN_HOST_READY\n')
  const frames = hostFrames(replacement)
  assert.equal(frames.length, 1)
  assert.deepEqual(frames[0].request, hostRead)
  replacement.stdout.write(JSON.stringify({ id: frames[0].id, result: 'ok' }) + '\n')
  assert.equal(await next, 'ok')
  assert.ok(!launches[1].stopped)
})

test('host channel rejects oversized unterminated replies without affecting the main tunnel', async (t) => {
  const { connection, launches } = harness(t)
  await connection.connect(target)
  const pending = connection.hostRequest(hostRead)
  launches[2].stdout.write('ALIGN_HOST_READY\n')
  launches[2].stdout.write('X'.repeat(2 * 1024 * 1024))
  await assert.rejects(pending, /响应过大/)
  assert.ok(launches[2].stopped)
  assert.ok(!launches[1].stopped)
})
