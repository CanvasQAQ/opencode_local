'use strict'

const { spawn } = require('node:child_process')
const { EventEmitter } = require('node:events')
const http = require('node:http')
const net = require('node:net')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const { isDeepStrictEqual } = require('node:util')
const { maxReply, pluginInput, pluginResult } = require('./remote-files.cjs')
const { discoverScript, stopScript, stopResult } = require('./serve-process.cjs')
const { runAgentProcess } = require('./agent-process.cjs')

const SSH =
  process.platform === 'win32'
    ? path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : '/usr/bin/ssh'
const LOOPBACK = '127.0.0.1'
const SSH_OPTIONS = [
  '-T',
  '-x',
  '-a',
  ...[
    'BatchMode=yes',
    'IgnoreUnknown=StdinNull',
    'StdinNull=no',
    'StrictHostKeyChecking=yes',
    'UpdateHostKeys=no',
    'ControlMaster=no',
    'ControlPath=none',
    'RemoteCommand=none',
    'PermitLocalCommand=no',
    'Tunnel=no',
    'ExitOnForwardFailure=yes',
    'ConnectTimeout=12',
    'ServerAliveInterval=8',
    'ServerAliveCountMax=2',
  ].flatMap((option) => ['-o', option]),
]

// Only these errors can leave the transport. In particular, never surface SSH
// stderr, remote banners, command strings, raw HTTP errors or spawn arguments.
class ConnectionError extends Error {}
const fail = (message) => new ConnectionError(message)
const cancelled = () => fail('连接已取消。')
const unavailable = () => fail('无法连接指定的 OpenCode 服务，请检查服务状态和远端端口。')
const missingLauncher = () => fail('启动入口不可用，请检查远端 opencode 或高级设置中的启动前缀。')

function port(value) {
  if (
    !['string', 'number'].includes(typeof value) ||
    !/^\d{1,5}$/.test(String(value)) ||
    +value < 1 ||
    +value > 65535
  )
    throw fail('端口应为 1 到 65535 之间的整数。')
  return +value
}

function profileOf(input) {
  if (!input || typeof input.host !== 'string') throw fail('请输入 SSH 主机。')
  const { user = '', prefix = '' } = input
  const host = input.host.trim()
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,252}$/.test(host) && !net.isIPv6(host))
    throw fail('请输入有效的 SSH 主机名、地址或别名。')
  if (typeof user !== 'string' || (user && !/^[\p{L}\p{N}_][\p{L}\p{N}_.@-]{0,127}$/u.test(user)))
    throw fail('SSH 用户名格式无效。')
  const startService = input.startService !== false
  if (
    startService &&
    prefix &&
    (typeof prefix !== 'string' ||
      prefix.length > 512 ||
      !/^(?:\/(?:[a-zA-Z0-9_.+-]+\/)*)?[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(prefix) ||
      prefix.split('/').some((part) => part === '.' || part === '..') ||
      /^(?:opencode|env|sh|bash|dash|exec|command|eval|nohup)$/i.test(path.posix.basename(prefix)))
  )
    throw fail('启动前缀只能填写一个程序名或绝对路径。')
  const remotePort = input.port == null || input.port === '' ? undefined : port(input.port)
  return {
    host,
    user,
    sshPort: input.sshPort == null || input.sshPort === '' ? undefined : port(input.sshPort),
    port: remotePort,
    autoPort: input.autoPort === true || !remotePort,
    resume: !!input.resume && !!remotePort,
    startService,
    prefix: startService ? prefix : '',
  }
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', () => reject(fail('本机无法分配 SSH 转发端口。')))
    server.listen(0, LOOPBACK, resolve)
  })
  const local = server.address().port
  await new Promise((resolve) => server.close(resolve))
  return local
}

// Direct HTTP on loopback. No system proxy, cookies, redirect or pooled sockets.
// Only a transport failure BEFORE receiving headers can signal a closed port.
function probe(origin, headers, signal) {
  return new Promise((resolve, reject) => {
    const timeout = AbortSignal.timeout(4500)
    let received = false
    const request = http.get(
      origin + '/global/health',
      {
        agent: false,
        headers,
        signal: AbortSignal.any([signal, timeout]),
      },
      (response) => {
        received = true
        response.on('error', () => reject(unavailable()))
        if (response.statusCode !== 200) {
          reject(
            [401, 403].includes(response.statusCode)
              ? fail('服务启用了访问认证，当前连接方式不支持该服务。')
              : fail('指定端口未返回有效的 OpenCode 健康状态。'),
          )
          response.destroy()
          return
        }
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
          if (body.length > 16384) {
            reject(unavailable())
            response.destroy()
          }
        })
        response.on('end', () => {
          let data
          try {
            data = JSON.parse(body)
          } catch {}
          if (data?.healthy !== true || typeof data.version !== 'string')
            return reject(fail('指定端口返回的数据不符合 OpenCode 协议。'))
          if (!/^v?1\.\d+\.\d+(?:[-+][A-Za-z0-9._+-]{1,64})?$/.test(data.version))
            return reject(fail('服务版本不兼容，请使用支持的 OpenCode 1.x 服务。'))
          resolve(data.version)
        })
      },
    )
    request.on('error', (error) => {
      if (signal.aborted) return reject(cancelled())
      if (timeout.aborted || received || error.code !== 'ECONNRESET') return reject(unavailable())
      resolve(null)
    })
  })
}

// Keep the remote command short for Windows OpenSSH. The validated assignments
// and constant script travel through stdin. The server has its own lifetime.
const findLauncher = `login_shell=\${SHELL:-/bin/sh}
case "$login_shell" in
  /*)
    if [ -x "$login_shell" ]; then
      if login_output=$("$login_shell" -lc 'printf "%s\\n" "$PATH"' </dev/null 2>/dev/null); then
        login_path=$(printf '%s\\n' "$login_output" | tail -n 1)
        if [ -n "$login_path" ]; then PATH=$login_path; export PATH; fi
      fi
    fi
    ;;
esac
bin=$(command -v "$launcher" 2>/dev/null) || exit 101
case "$bin" in /*) test -f "$bin" && test -x "$bin" || exit 101 ;; *) exit 101 ;; esac
command -v nohup >/dev/null 2>&1 || exit 101
`
function launcher({ profile, binaries }, port) {
  let source = "launcher='" + (profile.prefix || 'opencode') + "'\n"
  if (port) source += 'port=' + port + '\n'
  const files = binaries?.opencode
  source += 'opencode_bin=opencode\n'
  if (!files?.length) return source
  // Always quote literal paths, including spaces and single quotes. The
  // optional startup wrapper receives the resolved executable as one argument.
  const paths = files.map((file) => "'" + file.replaceAll("'", "'\\''") + "'").join(' ')
  return (
    source +
    `for candidate in ${paths}; do
  if [ -d "$candidate" ]; then candidate="$candidate/opencode"; fi
  if [ -f "$candidate" ] && [ -x "$candidate" ]; then
    opencode_bin=$candidate
    break
  fi
done
if [ "$launcher" = opencode ]; then launcher=$opencode_bin; fi
`
  )
}
const START = `{
set -eu
${findLauncher}
if command -v setsid >/dev/null 2>&1; then
  set -- nohup setsid "$bin"
else
  set -- nohup "$bin"
fi
if [ "$launcher" != "$opencode_bin" ]; then set -- "$@" "$opencode_bin"; fi
export OPENCODE_LOCAL_MANAGED_PORT="$port"
"$@" serve --hostname 127.0.0.1 --port "$port" --no-mdns </dev/null >/dev/null 2>&1 &
pid=$!
status=0
wait "$pid" || status=$?
exit "$status"
}
`

function classifySSH(line) {
  if (/host key verification failed|host identification has changed/i.test(line))
    return fail('SSH 主机密钥未受信任或已变化，请在终端核实主机指纹。')
  if (/permission denied|authentication failed/i.test(line))
    return fail('SSH 认证失败，请检查用户名、密钥和 SSH agent。')
  if (/administratively prohibited|port forwarding failed/i.test(line))
    return fail('SSH 端口转发被拒绝，请检查该主机的转发设置。')
  if (/could not resolve hostname/i.test(line))
    return fail('无法解析 SSH 主机，请检查主机名或 SSH 别名。')
  return null
}

function ssh(session, flags, command, { onOutput, onDiagnostic, outputLimit } = {}) {
  const { host, user, sshPort } = session.profile
  session.signal.throwIfAborted()
  const args = [...SSH_OPTIONS, ...flags]
  if (sshPort) args.push('-p', String(sshPort))
  if (user) args.push('-l', user)
  args.push('--', host)
  if (command) args.push(command)
  const child = session.spawn(SSH, args, {
    stdio: ['pipe', onOutput ? 'pipe' : 'ignore', 'pipe'],
    shell: false,
    windowsHide: true,
    env: { ...process.env, LC_ALL: 'C' },
  })
  session.children.add(child)
  let diagnostic
  let remaining = outputLimit
  child.stdin?.on('error', () => {}) // EPIPE is followed by the SSH exit event.
  for (const [stream, reader] of [
    [child.stdout, onOutput],
    [
      child.stderr,
      (line) => {
        diagnostic = classifySSH(line) || diagnostic
        onDiagnostic?.(line)
      },
    ],
  ]) {
    if (!stream || !reader) continue
    let tail = ''
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
      if (remaining !== undefined) {
        if (remaining < 0) return
        remaining -= Buffer.byteLength(chunk)
        if (remaining < 0) {
          diagnostic = fail('远端响应过大，请检查 SSH 环境')
          child.kill('SIGKILL')
          return
        }
      }
      const lines = (tail + chunk).split(/\r?\n/)
      tail = lines.pop().slice(-(outputLimit || 2048))
      for (const line of lines) reader(line)
    })
    stream.once('end', () => {
      if (tail) reader(tail)
    })
  }
  child.once('error', (error) => {
    diagnostic =
      error.code === 'ENOENT' ? fail('未找到系统 OpenSSH 客户端。') : fail('无法启动系统 SSH。')
  })
  const closed = new Promise((resolve) =>
    child.once('close', (code) => {
      session.children.delete(child)
      resolve({ code, diagnostic })
    }),
  )
  return { child, closed }
}

async function within(session, task, ms) {
  const { signal } = session
  signal.throwIfAborted()
  let timer
  let abort
  try {
    return await Promise.race([
      task,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(fail('SSH 连接超时，请检查网络和主机设置。')), ms)
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

async function checkForwards(session) {
  // -L does not clear inherited LocalForward, RemoteForward or DynamicForward.
  // Reject these before connecting, without changing the user's OpenSSH config.
  let extra = false
  const config = ssh(session, ['-G'], null, {
    onOutput: (line) => {
      if (/^(?:local|remote|dynamic)forward\s/i.test(line)) extra = true
    },
  })
  const result = await within(session, config.closed, 8000)
  if (result.code !== 0) throw result.diagnostic || fail('无法读取 SSH 配置。')
  if (extra) throw fail('该 SSH 别名配置了额外转发，请使用仅含连接设置的别名。')
}

async function discover(session) {
  const { port: saved, startService, resume } = session.profile
  const ports = []
  const command = ssh(session, ['-o', 'ClearAllForwardings=yes'], 'python3 -I -', {
    outputLimit: 16384,
    onOutput(line) {
      const match = /^OPENCODE_LOCAL_PORT (\d{1,5})( started)?$/.exec(line)
      if (match) ports.push(match)
    },
  })
  command.child.stdin.end(
    discoverScript(saved, startService ? launcher(session) + START : '', resume),
  )
  const { code, diagnostic } = await within(session, command.closed, 55000)
  session.signal.throwIfAborted()
  if (diagnostic) throw diagnostic
  if (code === 101) throw missingLauncher()
  if (code === 11 || code === 12)
    throw fail('无法核实服务进程或所属用户，请检查远端服务或在高级设置中指定端口。')
  if (code === 16) throw fail('未找到可用的 OpenCode 服务，请指定服务端口或开启自动启动。')
  if (code === 17) throw fail('找到多个 OpenCode 服务，请在高级设置中指定服务端口。')
  if (code === 18 || code === 19) throw fail('启动后无法确认服务，请重试或检查远端启动前缀和端口。')
  if (code === 255) throw fail('SSH 连接失败，请检查主机和认证设置。')
  if (code !== 0 || ports.length !== 1)
    throw fail('无法自动选择端口，请检查远端 python3 和 /proc，或在高级设置中指定服务端口。')
  return { port: port(ports[0][1]), started: !!ports[0][2] }
}

async function tunnel(session, remote) {
  const local = await session.freePort()
  let listening,
    binding = false,
    bound = false,
    conflict = false
  const ready = new Promise((resolve) => {
    listening = resolve
  })
  session.refusals = 0
  const forward = ssh(
    session,
    ['-v', '-N', '-L', LOOPBACK + ':' + local + ':' + LOOPBACK + ':' + remote],
    null,
    {
      onDiagnostic(line) {
        if (/^bind(?: \[[^\]]+\]:\d+)?: .*address already in use/i.test(line)) conflict = true
        // Do not submit an Authorization header to the temporary port before
        // OpenSSH reports a successful bind. The first log precedes bind(2);
        // listener creation and entry into the client loop both follow it.
        if (line.includes('Local forwarding listening on ' + LOOPBACK + ' port ' + local + '.'))
          binding = true
        if (binding && /channel \d+: new port-listener|Entering interactive session\./.test(line)) {
          bound = true
          listening(local)
        }
        if (/open failed: connect failed: connection refused/i.test(line)) session.refusals++
        if (/open failed: administratively prohibited/i.test(line)) session.fail(classifySSH(line))
      },
    },
  )
  forward.closed.then(({ diagnostic }) => {
    if (!bound && conflict && !diagnostic) listening(null)
    else session.fail(diagnostic || fail('SSH 隧道已关闭，请检查主机和认证设置。'))
  })
  return within(session, ready, 24000)
}

async function open(session) {
  await checkForwards(session)
  const { startService, autoPort } = session.profile
  const { port, started } = autoPort ? await discover(session) : session.profile
  const local = (await tunnel(session, port)) || (await tunnel(session, port))
  if (!local) throw fail('本机 SSH 转发端口被占用，请重试。')
  const origin = 'http://' + LOOPBACK + ':' + local
  const headers = {}
  const check = () => probe(origin, headers, session.signal)
  let version = await check()
  // The listener can precede HTTP readiness. Only a reset before headers
  // returns null. Authentication, protocol and redirect errors still abort.
  for (let i = 0; started && !version && i < 3; i++) {
    await pause(300, null, { signal: session.signal })
    version = await check()
  }
  if (!version && startService && !autoPort) {
    // A reset alone is ambiguous. Require two explicit refusals from OpenSSH
    // before starting anything. Never start on a timeout or an HTTP error.
    await pause(250, null, { signal: session.signal })
    if (!session.refusals) throw unavailable()
    const count = session.refusals
    version = await check()
    if (!version) {
      await pause(150, null, { signal: session.signal })
      if (session.refusals === count) throw unavailable()
      const command = ssh(session, ['-o', 'ClearAllForwardings=yes'], 'sh -s')
      command.closed.then(({ code, diagnostic }) => {
        if (diagnostic || (code !== 0 && code !== 102))
          session.fail(diagnostic || missingLauncher())
      })
      command.child.stdin.write(launcher(session, port) + START)
      const deadline = Date.now() + 35000
      while (!version && Date.now() < deadline) {
        await pause(400, null, { signal: session.signal })
        version = await check()
      }
      if (!version) throw fail('服务启动超时，请检查启动程序及服务端口。')
    }
  }
  if (!version) throw unavailable()
  session.signal.throwIfAborted()
  let failures = 0
  const monitor = async () => {
    if (session.signal.aborted) return
    const healthy = await check().catch(() => null)
    if (session.signal.aborted) return
    failures = healthy ? 0 : failures + 1
    if (failures >= 3) return session.fail(unavailable())
    session.timer = setTimeout(monitor, 8000)
    session.timer.unref()
  }
  session.timer = setTimeout(monitor, 8000)
  session.timer.unref()
  return { origin, headers, version, port }
}

function dispose(session) {
  if (!session) return Promise.resolve()
  if (session.stopped) return session.stopped
  session.controller.abort(cancelled())
  clearTimeout(session.timer)
  session.stopped = Promise.all(
    [...session.children].map(
      (child) =>
        new Promise((resolve) => {
          const kill = setTimeout(() => {
            child.kill('SIGKILL')
            resolve()
          }, 1800)
          child.once('close', () => {
            clearTimeout(kill)
            resolve()
          })
          child.stdin?.end()
          child.kill()
        }),
    ),
  )
  return session.stopped
}

class SshConnection extends EventEmitter {
  #session
  #io
  constructor(io = {}) {
    super()
    this.#io = {
      spawn: io.spawn || spawn,
      freePort: io.freePort || freePort,
      binaries: io.binaries,
    }
  }
  #begin(profile) {
    const controller = new AbortController()
    const session = {
      ...this.#io,
      profile,
      controller,
      signal: controller.signal,
      children: new Set(),
      fail: (error) => {
        if (controller.signal.aborted || this.#session !== session) return
        controller.abort(error)
        if (session.online) {
          this.#session = undefined
          void dispose(session)
          this.emit('offline')
        }
      },
    }
    session.ready = dispose(this.#session)
    this.#session = session
    return session
  }
  async connect(input) {
    const profile = profileOf(input)
    const previous = this.#session
    if (
      previous?.result &&
      isDeepStrictEqual(previous.profile, profile) &&
      !previous.signal.aborted
    )
      return previous.result
    const session = this.#begin(profile)
    session.result = session.ready
      .then(() => open(session))
      .then((result) => {
        session.signal.throwIfAborted()
        session.online = true
        return result
      })
      .catch(async (error) => {
        const reason = session.signal.reason || error
        if (this.#session === session) this.#session = undefined
        await dispose(session)
        throw reason instanceof ConnectionError ? reason : fail('SSH 连接失败，请检查连接设置。')
      })
    return session.result
  }
  // Independent of the HTTP tunnel and its health monitor. A launcher can
  // fork and exit, so the SSH child PID cannot identify the actual listener.
  async stopService(input, restart = false) {
    const profile = profileOf({ ...input, startService: restart })
    if (!profile.port) throw fail('请先连接服务或指定服务端口。')
    const session = this.#begin(profile)
    try {
      await session.ready
      let preflight = ''
      if (restart) {
        await checkForwards(session)
        preflight = launcher(session) + findLauncher
      }
      const control = ssh(session, ['-o', 'ClearAllForwardings=yes'], 'sh -s')
      control.child.stdin.end(
        'set -eu\n' +
          preflight +
          "exec python3 -I - <<'OPENCODE_STOP'\n" +
          stopScript(profile.port) +
          '\nOPENCODE_STOP\n',
      )
      const { code, diagnostic } = await within(session, control.closed, 30000)
      session.signal.throwIfAborted()
      if (diagnostic) throw diagnostic
      if (code === 101) throw missingLauncher()
      if (code === 255) throw fail('SSH 连接中断，请检查服务状态。')
      stopResult(code)
    } finally {
      if (this.#session === session) this.#session = undefined
      await dispose(session)
    }
  }
  runAgent(request, onLine, signal) {
    const session = this.#session
    if (!session?.online || session.signal.aborted) throw fail('请先连接远端服务')
    return runAgentProcess(
      (command, options) => ssh(session, ['-o', 'ClearAllForwardings=yes'], command, options),
      { ...request, candidates: session.binaries?.[request.argv[0]] },
      onLine,
      AbortSignal.any([session.signal, signal]),
    )
  }
  async pluginFile(request) {
    const session = this.#session
    if (!session?.online || session.signal.aborted) throw fail('请先连接远端服务')
    const input = pluginInput(request)
    let output = ''
    const command = ssh(session, ['-o', 'ClearAllForwardings=yes'], 'python3 -I -', {
      onOutput: (line) => (output += line + '\n'),
      outputLimit: maxReply,
    })
    try {
      command.child.stdin.end(input)
      const { code, diagnostic } = await within(session, command.closed, 30000)
      session.signal.throwIfAborted()
      if (diagnostic) throw diagnostic
      return pluginResult(code, output, request)
    } finally {
      if (session.children.has(command.child)) command.child.kill('SIGKILL')
    }
  }
  async disconnect() {
    const session = this.#session
    this.#session = undefined
    await dispose(session)
  }
}

module.exports = { SshConnection }
