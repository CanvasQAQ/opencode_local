// Exercise system OpenSSH against a disposable SSH server and local test processes.
// All addresses, keys, commands and service processes belong to this test.
const { Server, utils } = require('ssh2')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const net = require('node:net')
const { spawn } = require('node:child_process')
const { setTimeout: pause } = require('node:timers/promises')
const assert = require('node:assert/strict')
const { startFixture } = require('../fixture.cjs')
const { createConnections } = require('../../desktop/connections.cjs')
const { createStore } = require('../../desktop/store.cjs')
const { createConnectionTests } = require('../../desktop/connection-test.cjs')
const { SshConnection } = require('../../desktop/ssh.cjs')
const { command: agentCommand } = require('../../desktop/agent-process.cjs')
const { command: hostCommand } = require('../../desktop/host-channel.cjs')
const { inspectCursor } = require('../../desktop/cursor-models.cjs')
const { cursorTurn } = require('../../desktop/cursor-agent.cjs')
const { buildConfig } = require('../../scripts/build-config.cjs')
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
}
async function until(check, message, ms = 5000) {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() >= deadline) throw Error(message)
    await pause(30)
  }
}
async function freePort() {
  const socket = net.createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  return port
}
async function test() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-test-'))
  const hostKey = utils.generateKeyPairSync('ed25519')
  const client = utils.generateKeyPairSync('ed25519')
  const key = utils.parseKey(client.public)
  const fixture = await startFixture()
  const remote = Number(new URL(fixture.origin).port)
  const allowedPorts = new Set([remote])
  const autoPort = path.join(dir, 'auto.port')
  let syntheticLinux = false
  let stopCheck
  let agentShell = '/bin/sh'
  let hostChannels = 0
  const connections = new Set()
  const shells = new Set()
  const servicePids = new Set()
  const forwards = new Set()
  const sockets = new Set()
  const logins = []
  const server = new Server({ hostKeys: [hostKey.private] }, (conn) => {
    // ssh2's reject callback omits the failure description. Supply the message
    // OpenSSH reports for an actual refused TCP connection in this test.
    const channelOpenFail = conn._protocol.channelOpenFail.bind(conn._protocol)
    conn._protocol.channelOpenFail = (channel, reason, description) =>
      channelOpenFail(
        channel,
        reason,
        reason === 2 && !description ? 'Connection refused' : description,
      )
    connections.add(conn)
    conn.on('close', () => connections.delete(conn))
    conn.on('authentication', (auth) => {
      logins.push(auth.username)
      if (
        auth.method === 'publickey' &&
        auth.key.data.equals(key.getPublicSSH()) &&
        (!auth.signature || key.verify(auth.blob, auth.signature) === true)
      )
        auth.accept()
      else auth.reject()
    })
    conn.on('tcpip', (accept, reject, info) => {
      if (syntheticLinux && fs.existsSync(autoPort))
        allowedPorts.add(Number(fs.readFileSync(autoPort, 'utf8')))
      if (info.destIP !== '127.0.0.1' || !allowedPorts.has(info.destPort)) return reject()
      const sock = net.connect(info.destPort, '127.0.0.1')
      sockets.add(sock)
      sock.once('close', () => sockets.delete(sock))
      const refused = () => reject()
      sock.once('error', refused)
      sock.once('connect', () => {
        sock.removeListener('error', refused)
        const stream = accept()
        stream.on('error', () => sock.destroy())
        stream.on('close', () => sock.destroy())
        sock.on('error', () => stream.destroy())
        sock.pipe(stream).pipe(sock)
      })
    })
    conn.on('session', (accept) => {
      const session = accept()
      session.on('exec', (acceptExec, rejectExec, info) => {
        const plugin = info.command === 'python3 -I -'
        if (info.command === hostCommand) hostChannels++
        const agent = info.command === agentCommand || info.command === hostCommand
        if (!agent && !plugin && info.command !== 'sh -s') return rejectExec()
        const stream = acceptExec()
        const shell = agent ? agentShell : '/bin/sh'
        // Skip csh/tcsh startup files so the fixture never loads user aliases.
        const shellArgs = shell === '/bin/sh' ? ['-c'] : ['-f', '-c']
        const child = spawn(
          plugin ? 'python3' : shell,
          plugin ? ['-I', '-'] : agent ? [...shellArgs, info.command] : ['-s'],
          {
            cwd: dir,
            env: {
              ...process.env,
              ...(agent && { PATH: dir + ':' + process.env.PATH, MOCK_CURSOR_DIR: dir }),
              SHELL: syntheticLinux ? path.join(dir, 'login-shell') : shell,
            },
            stdio: ['pipe', 'pipe', 'pipe'],
          },
        )
        shells.add(child)
        child.stdin.on('error', () => {})
        stream.on('error', () => child.stdin.end())
        stream.on('close', () => {
          child.stdin.end()
          child.kill('SIGHUP')
        })
        const control = info.command === 'sh -s' && stopCheck
        if (control || (syntheticLinux && plugin)) {
          // Control checks always see a missing process table, even on Linux.
          // Discovery reads only the fixture's synthetic process tree.
          let source = ''
          stream.on('data', (chunk) => (source += chunk))
          stream.on('end', async () => {
            if (control) {
              if (!source.includes('proc = "/proc"')) return child.stdin.end('exit 1\n')
              control.received = true
              await control.promise
            }
            const root = control ? './missing-proc' : '.'
            child.stdin.end(source.replace('proc = "/proc"', 'proc = "' + root + '"'))
          })
        } else stream.pipe(child.stdin)
        child.stdout.pipe(stream, { end: false })
        child.stderr.pipe(stream.stderr, { end: false })
        child.on('close', (code) => {
          shells.delete(child)
          if (!stream.destroyed) {
            stream.exit(code ?? 1)
            stream.end()
          }
        })
      })
    })
    conn.on('error', () => conn.end())
  })
  const config = path.join(dir, 'config')
  const preferred = path.join(fs.realpathSync(dir), "工具 ' ${HOME} bin")
  fs.mkdirSync(preferred)
  const noExec = path.join(dir, 'not-executable')
  fs.writeFileSync(noExec, 'not a program', { mode: 0o600 })
  const list = path.join(dir, 'missing') + ':' + noExec + ':' + preferred
  fs.writeFileSync(
    path.join(dir, 'build.env'),
    'REMOTE_OPENCODE_BIN="' + list + '"\nREMOTE_CURSOR_AGENT_BIN="' + list + '/cursor-agent"\n',
  )
  const { binaries } = buildConfig(dir, {})
  const createSSH = () =>
    new SshConnection({
      binaries,
      spawn: (file, args, options) => {
        const child = spawn(file, ['-F', config, ...args], options)
        if (args.includes('-N')) {
          forwards.add(child)
          child.once('close', () => forwards.delete(child))
        }
        return child
      },
    })
  const ssh = createSSH()
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = server.address().port
    fs.writeFileSync(
      path.join(dir, 'known_hosts'),
      '[127.0.0.1]:' + port + ' ' + hostKey.public + '\n',
    )
    fs.writeFileSync(path.join(dir, 'identity'), client.private, { mode: 0o600 })
    fs.writeFileSync(
      config,
      `Host local-test second-test
      HostName 127.0.0.1
      User test
      Port ${port}
      IdentityFile "${path.join(dir, 'identity')}"
      IdentityAgent none
      IdentitiesOnly yes
      StdinNull yes
      UserKnownHostsFile "${path.join(dir, 'known_hosts')}"
      GlobalKnownHostsFile none
`,
    )
    const { origin, version } = await ssh.connect({ host: 'local-test', port: remote })
    assert.equal(version, '1.19.6')
    const response = await fetch(origin + '/session?directory=/work/demo')
    assert.equal((await response.json())[0].id, 'ses_demo')
    const project = fs.realpathSync(dir)
    fs.writeFileSync(
      path.join(dir, 'cursor-agent'),
      '#!/bin/sh\nexec ' +
        [process.execPath, path.join(__dirname, '../mock-cursor-agent.cjs')].map(quote).join(' ') +
        ' "$@"\n',
      { mode: 0o700 },
    )
    let native
    const cwd = path.join(project, "项目 ' with spaces ${HOME}")
    fs.mkdirSync(cwd)
    async function cli(text, controller = new AbortController(), emit = () => {}) {
      const turn = cursorTurn({
        text,
        mode: 'plan',
        model: 'composer-2',
        resume: native,
        bind: (id) => (native = id),
        emit,
      })
      const code = await ssh.runAgent(
        { directory: cwd, argv: turn.argv },
        (line) => {
          const frame = JSON.parse(line)
          if (frame.subtype === 'init') {
            assert.equal(frame.cwd, cwd)
            assert.equal(frame.model, 'composer-2')
          }
          turn.line(line)
        },
        controller.signal,
      )
      return turn.finish(code)
    }
    const prompt = '--force\n\' " ; $(echo not-shell) ' + '中文'.repeat(8000)
    const customAgent = path.join(preferred, 'cursor-agent')
    const marker = path.join(dir, 'candidate-used')
    fs.writeFileSync(
      customAgent,
      '#!/bin/sh\necho selected > ' +
        quote(marker) +
        '\nexec ' +
        quote(path.join(dir, 'cursor-agent')) +
        ' "$@"\n',
      { mode: 0o700 },
    )
    for (const shell of ['/bin/sh', '/bin/csh', '/bin/tcsh']) {
      if (shell !== '/bin/sh' && !fs.existsSync(shell)) continue
      agentShell = shell
      native = undefined
      fs.writeFileSync(marker, '')
      fs.chmodSync(customAgent, 0o700)
      const catalog = await inspectCursor(ssh, cwd, new AbortController().signal)
      assert.ok(catalog.partial && catalog.modes && catalog.model)
      assert.equal(catalog.models[1].key, 'composer-2')
      fs.writeFileSync(marker, '')
      assert.equal(await cli(prompt), '第1轮 · ' + prompt)
      assert.equal(fs.readFileSync(marker, 'utf8'), 'selected\n')
      fs.chmodSync(customAgent, 0o600)
      assert.equal(await cli('第一条是什么'), '第2轮 · ' + prompt)
      const stop = new AbortController()
      await assert.rejects(
        cli('模拟等待', stop, (event) => {
          if (event.type === 'text') stop.abort()
        }),
        { name: 'AbortError' },
      )
      const agentPid = Number(fs.readFileSync(path.join(dir, native + '.pid')))
      await until(() => !alive(agentPid), 'CLI process remained after stop')
      console.log(
        '✓ Cursor over SSH via %s: discovery, model, mode, --force, multiline input, PATH fallback, resume and cancellation',
        shell,
      )
    }
    const alias = path.join(project, 'agent-link')
    fs.symlinkSync(cwd, alias)
    const signal = new AbortController().signal
    await assert.rejects(
      ssh.runAgent({ directory: alias, argv: ['cursor-agent'] }, () => {}, signal),
      /远端目录/,
    )
    await assert.rejects(
      ssh.runAgent({ directory: cwd, argv: ['missing-cli-' + native] }, () => {}, signal),
      /远端未找到/,
    )
    assert.equal((await fetch(origin + '/global/health')).status, 200)
    const request = { directory: project, id: 'images' }
    const header = '// ' + '测试'.repeat(5000)
    const source = header + '\n' + 'x'.repeat(256 * 1024)
    const first = await ssh.pluginFile({ ...request, action: 'check' })
    assert.deepEqual(first, { hash: null, header: null, writable: true })
    const installed = await ssh.pluginFile({
      ...request,
      action: 'install',
      source,
      expected: null,
    })
    assert.equal(installed.header, header)
    assert.deepEqual(await ssh.pluginFile({ ...request, action: 'check' }), installed)
    await assert.rejects(
      ssh.pluginFile({ ...request, action: 'install', source, expected: null }),
      /重新检测/,
    )
    assert.deepEqual(
      await ssh.pluginFile({ ...request, action: 'remove', expected: installed.hash }),
      first,
    )
    console.log('✓ SSH plugin check, install, long header, conflict and removal')
    // Exercise the same helper over the system SSH client. All reads, command
    // output and HTTP traffic stay inside this temporary loopback fixture.
    const call = (request) => ssh.hostRequest({ directory: cwd, ...request }, signal)
    const sample = '状态.json'
    fs.writeFileSync(path.join(cwd, sample), prompt)
    assert.equal(hostChannels, 0)
    const [text, stat, output, http] = await Promise.all([
      call({ op: 'readText', path: sample }),
      call({ op: 'stat', path: sample }),
      call({ op: 'exec', program: 'pwd', args: [] }),
      call({ op: 'fetch', method: 'GET', url: fixture.origin + '/global/health', headers: {} }),
    ])
    assert.equal(text, prompt)
    assert.equal(stat.size, Buffer.byteLength(prompt))
    assert.deepEqual(output, { code: 0, stdout: cwd + '\n', stderr: '' })
    assert.equal(http.status, 200)
    const loginCount = logins.length
    for (let i = 0; i < 4; i++) {
      fs.writeFileSync(path.join(cwd, sample), String(i))
      assert.equal(await call({ op: 'readText', path: sample }), String(i))
    }
    assert.equal(hostChannels, 1)
    assert.equal(logins.length, loginCount)
    assert.equal((await fetch(origin + '/global/health')).status, 200)
    console.log('✓ Host reads, stat, exec, HTTP and repeated polls reused one OpenSSH channel')
    let started = false
    const interrupted = assert.rejects(
      cli('模拟等待', new AbortController(), () => {
        started = true
      }),
      /取消|中断/,
    )
    await until(() => started, 'CLI did not start before disconnect')
    const activePid = Number(fs.readFileSync(path.join(dir, native + '.pid')))
    assert.ok(alive(activePid))
    await ssh.disconnect()
    await interrupted
    await until(() => !alive(activePid), 'CLI process remained after SSH disconnect')
    await until(() => connections.size === 0, 'SSH connection remained after fixture disconnect')
    console.log('✓ System OpenSSH -> authenticated loopback tunnel -> fixture session')

    const other = await startFixture()
    const secondPort = Number(new URL(other.origin).port)
    allowedPorts.add(secondPort)
    const store = createStore(dir)
    const pool = createConnections({
      store,
      createSSH,
      status: () => {},
      confirm: async () => ({ response: 1 }),
    })
    const missing = path.join(dir, 'launcher-missing')
    try {
      const [a, b] = await Promise.all([
        pool.connect({ host: 'local-test', port: remote, prefix: missing }),
        pool.connect({ host: 'second-test', port: secondPort }),
      ])
      assert.ok(a.id && b.id)
      const first = pool.get(a.id).state.route
      const second = pool.get(b.id).state.route
      assert.notEqual(first, second)
      assert.equal(forwards.size, 2)
      const original = [...forwards]
      const gateway = pool.byRoute(first).gateway
      const verifyOnline = async () => {
        assert.equal(pool.get(a.id).state.phase, 'online')
        assert.equal(pool.get(a.id).state.route, first)
        assert.equal(pool.byRoute(first)?.gateway, gateway)
        assert.equal(pool.get(b.id).state.route, second)
        assert.equal(forwards.size, 2)
        assert.ok(original.every((child) => forwards.has(child)))
        const info = await gateway.pluginRequest('/work/demo', '/path')
        assert.equal(info.directory, '/work/demo')
      }
      for (const [action, message] of [
        ['restart', /启动入口/],
        ['stop', /无法读取远端端口列表/],
      ]) {
        // Hold the independent SSH command before it runs. A replacement
        // tunnel after failure would not preserve the live gateway or route.
        stopCheck = Promise.withResolvers()
        const pending = pool.service({ id: a.id, route: first, action })
        try {
          await until(() => stopCheck.received, action + ' did not open its control session')
          assert.equal(connections.size, 3)
          assert.equal(shells.size, 1)
          if (action === 'stop')
            assert.equal(store.read().profiles.find((p) => p.id === a.id).stopped, true)
          await verifyOnline()
        } finally {
          stopCheck.resolve()
          stopCheck = undefined
        }
        const result = await pending
        assert.match(result.error, message)
        assert.equal(result.logID, a.id)
        assert.ok(!store.read().profiles.find((p) => p.id === a.id).stopped)
        await until(
          () => connections.size === 2 && !shells.size,
          action + ' control session leaked',
        )
        await verifyOnline()
      }
      console.log('✓ Failed restart and stop checks preserve both live OpenSSH tunnels and routes')
      assert.equal(
        other.requests.some((r) => r.path === '/path'),
        false,
      )
      await pool.disconnect(a.id)
      assert.equal(pool.byRoute(first), undefined)
      assert.equal(forwards.size, 1)
      const info = await pool.byRoute(second).gateway.pluginRequest('/work/other', '/path')
      assert.equal(info.directory, '/work/other')
      assert.ok(other.requests.some((r) => r.path === '/path' && r.directory === '/work/other'))
      assert.deepEqual(store.read().resumeHosts, [b.id])
    } finally {
      await pool.close()
      other.close()
      allowedPorts.delete(secondPort)
    }
    await until(() => connections.size === 0 && forwards.size === 0, 'Multi-host SSH tunnel leaked')
    console.log(
      '✓ Two simultaneous OpenSSH forwards, independent routing, disconnection and cleanup',
    )

    // The fixture is healthy, but it is not a managed OpenCode listener.
    // Exercise the real launch script and bind(0) against that conflict, then
    // find the detached replacement without an explicit port or saved profile.
    syntheticLinux = true
    fs.mkdirSync(path.join(dir, 'net'))
    fs.writeFileSync(path.join(dir, 'net/tcp'), 'local_address\n')
    // Both direct and tunneled reads use fixtures. Redirect /proc inspection
    // into the synthetic Linux tree above, including on Linux test machines.
    const diagnostics = createConnectionTests({
      store: createStore(dir),
      appVersion: '1.0.0',
      createSSH,
    })
    const form = { host: 'local-test', user: 'explicit-user', port: remote, prefix: 'never-launch' }
    const before = logins.length
    const probes = []
    const report = await diagnostics.run({ id: 1, form }, (data) => probes.push(data))
    assert.equal(report.result, 'ok', report.text)
    assert.match(report.text, /sameUser=false/)
    assert.match(report.text, /stage=events state=ok/)
    assert.match(report.text, /远端直查 .*status=200/)
    assert.doesNotMatch(
      JSON.stringify([report, ...probes]),
      /local-test|explicit-user|never-launch|ses_demo/,
    )
    assert.ok(
      probes.some((snapshot) =>
        snapshot.steps.some((s) => s.stage === 'tunnel' && s.state === 'running'),
      ),
    )
    assert.ok(logins.length > before && logins.slice(before).every((name) => name === form.user))
    const deniedRequests = []
    const denied = require('node:http').createServer((req, res) => {
      deniedRequests.push([req.method, req.url, req.headers.authorization])
      res
        .writeHead(401, {
          'WWW-Authenticate': 'Basic realm="secret-realm"',
          'Content-Type': 'text/plain',
        })
        .end('private-body')
    })
    denied.listen(0, '127.0.0.1')
    await once(denied, 'listening')
    const deniedPort = denied.address().port
    allowedPorts.add(deniedPort)
    try {
      const auth = await diagnostics.run({ id: 2, form: { ...form, port: deniedPort } }, () => {})
      assert.equal(auth.result, 'error', auth.text)
      assert.match(auth.summary, /401/)
      assert.equal(auth.text.match(/scheme=Basic/g)?.length, 2)
      assert.doesNotMatch(auth.text, /secret-realm|private-body|explicit-user/)
      assert.deepEqual(deniedRequests, Array(2).fill(['GET', '/global/health', undefined]))
    } finally {
      await new Promise((resolve) => denied.close(resolve))
      allowedPorts.delete(deniedPort)
    }
    const empty = await diagnostics.run({ id: 3, form: { ...form, port: '', user: '' } }, () => {})
    assert.match(empty.text, /DISCOVERY_EMPTY/)
    assert.equal(empty.steps.find((s) => s.stage === 'inspect').state, 'ok')
    await until(() => connections.size === 0 && forwards.size === 0, 'Diagnostic tunnel leaked')
    console.log(
      '✓ Read-only SSH tests compared usernames, verified event headers and isolated dual HTTP 401 responses',
    )
    fs.writeFileSync(path.join(dir, 'login-shell'), '#!/bin/sh\necho "$PWD:$PATH"\n', {
      mode: 0o700,
    })
    const autoPid = path.join(dir, 'auto.pid')
    fs.writeFileSync(
      path.join(dir, 'opencode'),
      '#!/bin/sh\n[ "$1" = serve ] || exit 1\nexec ' +
        [process.execPath, path.join(__dirname, 'service.cjs'), autoPid].map(quote).join(' ') +
        ' "$@"\n',
      { mode: 0o700 },
    )
    const managed = await ssh.connect({
      host: 'local-test',
      port: remote,
      autoPort: true,
      sshPort: port,
    })
    assert.notEqual(managed.port, remote)
    const pid = Number(fs.readFileSync(autoPid, 'utf8'))
    servicePids.add(pid)
    assert.equal((await (await fetch(managed.origin)).json()).pid, pid)
    await ssh.disconnect()
    const found = await ssh.connect({ host: 'local-test', startService: false })
    assert.equal(found.port, managed.port)
    assert.equal((await (await fetch(found.origin)).json()).pid, pid)
    await ssh.disconnect()
    syntheticLinux = false
    console.log(
      '✓ Automatic conflict recovery, direct opencode launch and host-only managed service reuse',
    )

    const customOpenCode = path.join(preferred, 'opencode')
    for (const mode of ['configured', 'foreground', 'exit102']) {
      const remotePort = await freePort()
      allowedPorts.add(remotePort)
      const pidFile = path.join(dir, mode + '.pid')
      const launchFile = path.join(dir, mode + '.launches')
      const launcher = mode === 'configured' ? customOpenCode : path.join(dir, mode + '-launcher')
      const profile = {
        host: 'local-test',
        port: remotePort,
        prefix: mode === 'configured' ? '' : launcher,
      }
      // Removing execute permission must also restore the original wrapper
      // contract without changing the compiled candidates or restarting SSH.
      if (mode === 'exit102') fs.chmodSync(customOpenCode, 0o600)
      const firstArg =
        mode === 'configured' ? 'serve' : mode === 'exit102' ? 'opencode' : customOpenCode
      const service =
        [process.execPath, path.join(__dirname, 'service.cjs'), pidFile].map(quote).join(' ') +
        ' "$@"'
      fs.writeFileSync(
        launcher,
        '#!/bin/sh\n' +
          '[ "$1" = ' +
          quote(firstArg) +
          ' ] || exit 1\n' +
          'printf "launch\\n" >> ' +
          quote(launchFile) +
          '\n' +
          (mode !== 'exit102'
            ? 'exec ' + service + '\n'
            : service + ' </dev/null >/dev/null 2>&1 &\nexit 102\n'),
        { mode: 0o700 },
      )
      const readPid = () => {
        if (!fs.existsSync(pidFile)) return null
        const pid = Number(fs.readFileSync(pidFile, 'utf8'))
        servicePids.add(pid)
        return pid
      }
      const directHealth = async () => {
        try {
          const r = await fetch('http://127.0.0.1:' + remotePort + '/global/health', {
            signal: AbortSignal.timeout(1000),
          })
          return r.ok && (await r.json()).healthy === true
        } catch {
          return false
        }
      }
      try {
        const first = await ssh.connect(profile)
        assert.equal(first.version, '1.19.6')
        assert.deepEqual(first.headers, {})
        const pid = readPid()
        assert.ok(pid && alive(pid), mode + ' service must be running')
        await ssh.disconnect()
        await until(() => connections.size === 0, mode + ' SSH connection remained open')
        assert.ok(alive(pid), mode + ' service stopped on disconnect')
        assert.equal(await directHealth(), true, mode + ' service failed after disconnect')
        const second = await ssh.connect(profile)
        assert.equal(second.version, first.version)
        assert.equal(
          fs.readFileSync(launchFile, 'utf8'),
          'launch\n',
          mode + ' service launched twice',
        )
        const lost = once(ssh, 'offline', { signal: AbortSignal.timeout(5000) })
        assert.equal(forwards.size, 1)
        for (const child of forwards) child.kill('SIGKILL')
        await lost
        await until(() => connections.size === 0, mode + ' broken SSH connection remained')
        assert.ok(alive(pid), mode + ' service stopped when tunnel was killed')
        assert.equal(await directHealth(), true)
        // Reuse the same isolated process table without pausing the command.
        stopCheck = {}
        try {
          await assert.rejects(ssh.stopService({ ...profile, prefix: missing }, true), /启动入口/)
          await assert.rejects(ssh.stopService(profile), { reason: 'STOP_PROC', stopUnsent: true })
        } finally {
          stopCheck = undefined
        }
        assert.equal(await directHealth(), true)
        console.log(
          '✓ ' +
            mode +
            ' launcher survived disconnect, tunnel loss and refused unsafe stops; reconnect reused one service',
        )
      } finally {
        readPid()
        await ssh.disconnect()
      }
    }
  } finally {
    await ssh.disconnect()
    for (const child of shells) child.kill('SIGKILL')
    for (const conn of connections) conn.end()
    for (const sock of sockets) sock.destroy()
    await new Promise((resolve) => server.close(resolve))
    fixture.close()
    // Record late-starting services before cleaning up the test-owned directory.
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.pid')))
      servicePids.add(Number(fs.readFileSync(path.join(dir, file), 'utf8')))
    for (const pid of servicePids) if (alive(pid)) process.kill(pid, 'SIGTERM')
    await until(
      () => [...servicePids].every((pid) => !alive(pid)),
      'Test service process survived cleanup',
    )
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
test().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
