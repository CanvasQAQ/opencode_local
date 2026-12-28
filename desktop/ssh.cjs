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
class ConnectionError extends Error {
  constructor(reason, message, stage = 'config', exit) {
    const hasExit = Number.isInteger(exit) && exit > 0 && exit <= 255
    super(hasExit ? message.replace(/。?$/, '（退出码 ' + exit + '）。') : message)
    this.reason = reason
    this.stage = stage
  }
}
const fail = (...args) => new ConnectionError(...args)
const cancelled = (stage) => fail('CANCELLED', '连接已取消。', stage)
const missingLauncher = () =>
  fail(
    'LAUNCH_MISSING',
    '启动入口不可用，请检查远端 opencode、启动前缀和 nohup 的执行权限。',
    'launch',
    101,
  )
const launchTimeout = () =>
  fail('LAUNCH_TIMEOUT', '等待 35 秒后 OpenCode 服务仍未就绪，请检查启动程序及服务端口。', 'launch')
const launchFailed = (code) =>
  fail('LAUNCH_EXIT', '远端启动程序异常退出，请检查启动前缀和 OpenCode 服务日志。', 'launch', code)
const healthError = (reason, message) => fail(reason, message, 'health')
const resetError = (refused) =>
  refused
    ? healthError('SERVICE_REFUSED', '远端服务端口拒绝连接，请核对端口并确认 OpenCode 正在运行。')
    : healthError('HEALTH_RESET', '收到健康检查响应前连接已重置，请核对服务端口和 SSH 转发。')

function port(value) {
  if (
    !['string', 'number'].includes(typeof value) ||
    !/^\d{1,5}$/.test(String(value)) ||
    +value < 1 ||
    +value > 65535
  )
    throw fail('INVALID_PORT', '端口应为 1 到 65535 之间的整数。')
  return +value
}

function profileOf(input) {
  if (!input || typeof input.host !== 'string') throw fail('INVALID_HOST', '请输入 SSH 主机。')
  const { user = '', prefix = '' } = input
  const host = input.host.trim()
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,252}$/.test(host) && !net.isIPv6(host))
    throw fail('INVALID_HOST', '请输入有效的 SSH 主机名、地址或别名。')
  if (typeof user !== 'string' || (user && !/^[\p{L}\p{N}_][\p{L}\p{N}_.@-]{0,127}$/u.test(user)))
    throw fail('INVALID_USER', 'SSH 用户名格式无效。')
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
    throw fail('INVALID_PREFIX', '启动前缀只能填写一个程序名或绝对路径。')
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
    server.once('error', () => reject(fail('TUNNEL_BIND', '本机无法分配 SSH 转发端口。', 'tunnel')))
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
    const interrupted = (error) => {
      if (signal.aborted) return reject(cancelled('health'))
      if (timeout.aborted)
        return reject(
          healthError('HEALTH_TIMEOUT', 'OpenCode 健康检查超时（4.5 秒），请检查服务负载和网络。'),
        )
      if (received)
        return reject(
          healthError('HEALTH_TRUNCATED', '健康检查响应中途断开，请检查 OpenCode 服务。'),
        )
      if (error.code === 'ECONNRESET') return resolve(null)
      if (error.code === 'ECONNREFUSED')
        return reject(healthError('TUNNEL_REFUSED', '本机 SSH 转发端口拒绝连接，请重新连接主机。'))
      if (/^HPE_/.test(error.code))
        return reject(
          healthError('HEALTH_PROTOCOL', '服务端口未返回有效的 HTTP 响应，请核对 OpenCode 端口。'),
        )
      reject(
        healthError(
          'HEALTH_REQUEST',
          '无法通过 SSH 隧道检查 OpenCode 服务，请检查网络和服务端口。',
        ),
      )
    }
    const request = http.get(
      origin + '/global/health',
      {
        agent: false,
        headers,
        signal: AbortSignal.any([signal, timeout]),
      },
      (response) => {
        received = true
        response.on('error', interrupted)
        const status = response.statusCode
        if (status !== 200) {
          const detail = Number.isInteger(status) ? '（HTTP ' + status + '）' : ''
          if (status === 401 || status === 403)
            reject(
              healthError(
                'HEALTH_AUTH',
                '服务拒绝健康检查' + detail + '，当前连接方式不支持 HTTP 访问认证。',
              ),
            )
          else
            reject(
              healthError(
                'HEALTH_HTTP',
                'OpenCode 健康检查失败' + detail + '，请检查服务状态和端口。',
              ),
            )
          response.destroy()
          return
        }
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
          if (body.length > 16384) {
            reject(healthError('HEALTH_SIZE', '健康检查响应过大，请核对 OpenCode 服务端口。'))
            response.destroy()
          }
        })
        response.on('end', () => {
          let data
          try {
            data = JSON.parse(body)
          } catch {}
          if (data?.healthy === false)
            return reject(
              healthError('HEALTH_UNHEALTHY', 'OpenCode 服务报告异常，请检查服务端日志。'),
            )
          if (data?.healthy !== true || typeof data.version !== 'string')
            return reject(
              healthError('HEALTH_PROTOCOL', '指定端口返回的数据不符合 OpenCode 协议。'),
            )
          if (!/^v?1\.\d+\.\d+(?:[-+][A-Za-z0-9._+-]{1,64})?$/.test(data.version))
            return reject(
              healthError('HEALTH_VERSION', '服务版本不兼容，请使用支持的 OpenCode 1.x 服务。'),
            )
          resolve(data.version)
        })
      },
    )
    request.on('error', interrupted)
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

// Match terminal OpenSSH diagnostics, not individual address attempts from
// verbose mode. A forwarded channel refusal is about OpenCode, not sshd.
// prettier-ignore
const sshErrors = [
  [/host identification has changed/i, 'SSH_KEY_CHANGED', 'SSH 主机密钥已变化，请先核实远端主机指纹。'],
  [/host key verification failed/i, 'SSH_HOST_KEY', 'SSH 主机密钥验证失败，请在终端核实主机指纹。'],
  [/bad owner or permissions/i, 'SSH_PERMISSIONS', 'SSH 配置文件的所有者或权限不正确，请检查本机配置。'],
  [/bad configuration option|terminating, \d+ bad configuration/i, 'SSH_CONFIG', 'SSH 配置项无效，请检查本机配置和 OpenSSH 版本。'],
  [/too many authentication failures/i, 'SSH_AUTH_LIMIT', 'SSH 认证尝试过多，请检查该主机指定的密钥和 SSH agent。'],
  [/^load key .*: (bad permissions|invalid format|permission denied)/i, 'SSH_KEY', '无法读取 SSH 私钥，请检查密钥格式和文件权限。'],
  [/^sign_and_send_pubkey: signing failed/i, 'SSH_SIGN', 'SSH 密钥签名失败，请检查 SSH agent 和密钥解锁状态。'],
  [/^bind .*: permission denied/i, 'TUNNEL_BIND', '本机 SSH 转发端口绑定被拒绝，请检查本机权限。'],
  [/administratively prohibited|port forwarding failed/i, 'SSH_FORWARD', 'SSH 端口转发被拒绝，请检查该主机的转发设置。'],
  [/permission denied|authentication failed/i, 'SSH_AUTH', 'SSH 认证失败，请检查用户名、密钥和 SSH agent。'],
  [/could not resolve hostname/i, 'SSH_DNS', '无法解析 SSH 主机，请检查主机名或 SSH 别名。'],
  [/^ssh: connect to host .*: connection refused/i, 'SSH_REFUSED', 'SSH 连接被拒绝，请检查 SSH 端口和远端 SSH 服务。'],
  [/^ssh: connect to host .*: (no route to host|network is unreachable|host is down)/i, 'SSH_UNREACHABLE', '无法到达 SSH 主机，请检查网络和路由。'],
  [/^ssh: connect to host .*timed out|^connection timed out|^timeout, server .* not responding/i, 'SSH_TIMEOUT', 'SSH 连接超时，请检查网络、防火墙和 SSH 端口。'],
  [/unable to negotiate|no matching (?:host key|key exchange|cipher)/i, 'SSH_NEGOTIATION', 'SSH 协商失败，请检查客户端和服务端支持的算法。'],
  [/connection reset by|^connection to .* broken pipe|^client_loop: .*broken pipe/i, 'SSH_RESET', 'SSH 连接被重置，请检查网络和远端 SSH 服务。'],
  [/^connection closed by|^connection to .* closed by remote host/i, 'SSH_CLOSED', '对端已关闭 SSH 连接，请检查远端 SSH 服务。'],
]

function ssh(session, flags, command, { onOutput, onDiagnostic, outputLimit } = {}) {
  const { host, user, sshPort } = session.profile
  const { stage } = session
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
  let diagnostic, hint
  let remaining = outputLimit
  child.stdin?.on('error', () => {}) // EPIPE is followed by the SSH exit event.
  for (const [stream, reader] of [
    [child.stdout, onOutput],
    [
      child.stderr,
      (line) => {
        // A rejected key can be followed by a successful alternative.
        // Do not turn SSH warnings into failures of successful commands.
        if (/^(?:debug1: )?authenticated to /i.test(line)) hint = undefined
        const match = sshErrors.find(([pattern]) => pattern.test(line))
        if (match) hint ??= match
        onDiagnostic?.(line, match)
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
          diagnostic = fail('SSH_OUTPUT_LIMIT', '远端响应过大，请检查 SSH 环境。', stage)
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
      error.code === 'ENOENT'
        ? fail('SSH_MISSING', '未找到系统 OpenSSH 客户端。', stage)
        : fail('SSH_SPAWN', '无法启动系统 SSH，请检查本机 OpenSSH 安装及执行权限。', stage)
  })
  const closed = new Promise((resolve) =>
    child.once('close', (code) => {
      session.children.delete(child)
      if (!diagnostic && hint && (code === 255 || code === null))
        diagnostic = fail(hint[1], hint[2], stage, code)
      resolve({ code, diagnostic })
    }),
  )
  return { child, closed }
}

async function within(session, task, ms, operation) {
  const { signal } = session
  signal.throwIfAborted()
  let timer
  let abort
  try {
    return await Promise.race([
      task,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(
            fail(
              'SSH_TIMEOUT',
              operation + '超时（' + ms / 1000 + ' 秒），请检查网络和主机设置。',
              session.stage,
            ),
          )
        }, ms)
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
  session.progress('config')
  // -L does not clear inherited LocalForward, RemoteForward or DynamicForward.
  // Reject these before connecting, without changing the user's OpenSSH config.
  let extra = false
  const config = ssh(session, ['-G'], null, {
    onOutput: (line) => {
      if (/^(?:local|remote|dynamic)forward\s/i.test(line)) extra = true
    },
  })
  const result = await within(session, config.closed, 8000, '读取 SSH 配置')
  if (result.code !== 0)
    throw (
      result.diagnostic ||
      fail(
        'SSH_CONFIG',
        '无法读取 SSH 配置，请在终端用 ssh -G 检查主机配置。',
        'config',
        result.code,
      )
    )
  if (extra)
    throw fail('SSH_EXTRA_FORWARD', '该 SSH 别名配置了额外转发，请使用仅含连接设置的别名。')
}

async function discover(session) {
  const { port: saved, startService, resume } = session.profile
  session.progress('discovery', saved)
  const ports = []
  let launchExit
  const command = ssh(session, ['-o', 'ClearAllForwardings=yes'], 'python3 -I -', {
    outputLimit: 16384,
    onOutput(line) {
      const match = /^OPENCODE_LOCAL_PORT (\d{1,5})( started)?$/.exec(line)
      if (match) ports.push(match)
      const launch = /^OPENCODE_LOCAL_LAUNCH (\d{1,5})$/.exec(line)
      if (
        startService &&
        launch &&
        +launch[1] > 0 &&
        +launch[1] <= 65535 &&
        session.stage === 'discovery'
      )
        session.progress('launch', +launch[1])
      const exit = /^OPENCODE_LOCAL_EXIT (\d{1,3})$/.exec(line)
      if (exit) launchExit = +exit[1]
    },
  })
  command.child.stdin.end(
    discoverScript(saved, startService ? launcher(session) + START : '', resume),
  )
  const { code, diagnostic } = await within(session, command.closed, 55000, '自动选择服务端口')
  session.signal.throwIfAborted()
  if (diagnostic) throw diagnostic
  if (code === 101) throw missingLauncher()
  if (code === 18) throw launchFailed(launchExit)
  if (code === 19) throw launchTimeout()
  const error = (reason, message) => fail(reason, message, session.stage, code)
  if (code === 11)
    throw error('DISCOVERY_PROCESS', '无法核实服务监听进程，请检查远端服务或在高级设置中指定端口。')
  if (code === 12)
    throw error('DISCOVERY_OWNER', '无法核实服务所属用户，请检查 SSH 账号和远端进程权限。')
  if (code === 14)
    throw error(
      'DISCOVERY_PROC',
      '无法读取远端 Linux 的 /proc 网络信息，请在高级设置中指定服务端口。',
    )
  if (code === 16)
    throw error('DISCOVERY_EMPTY', '未找到可用的 OpenCode 服务，请指定服务端口或开启自动启动。')
  if (code === 17)
    throw error('DISCOVERY_MULTIPLE', '找到多个 OpenCode 服务，请在高级设置中指定服务端口。')
  if (code === 126 || code === 127)
    throw error(
      'DISCOVERY_PYTHON',
      '无法运行远端 python3，请检查安装和执行权限，或在高级设置中指定服务端口。',
    )
  if (code === 255) throw error('SSH_EXIT', '自动选择端口时 SSH 异常退出，请检查主机和认证设置。')
  if (code !== 0)
    throw error(
      'DISCOVERY_FAILED',
      '无法自动选择端口，请检查远端 python3 和 /proc，或在高级设置中指定服务端口。',
    )
  if (ports.length !== 1 || +ports[0][1] < 1 || +ports[0][1] > 65535)
    throw error(
      'DISCOVERY_RESPONSE',
      '远端未返回唯一有效的服务端口，请检查 SSH 环境或手动指定端口。',
    )
  return { port: +ports[0][1], started: !!ports[0][2] }
}

async function tunnel(session, remote) {
  session.progress('tunnel', remote)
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
      onDiagnostic(line, match) {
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
        if (match?.[1] === 'SSH_FORWARD' && /open failed: administratively prohibited/i.test(line))
          session.fail(fail(match[1], match[2], 'tunnel'))
      },
    },
  )
  forward.closed.then(({ code, diagnostic }) => {
    if (!bound && conflict && !diagnostic) listening(null)
    else
      session.fail(
        diagnostic ||
          fail(
            'TUNNEL_CLOSED',
            bound
              ? 'SSH 隧道已关闭，请检查网络和远端 SSH 服务。'
              : '未能建立 SSH 隧道，请检查主机和认证设置。',
            'tunnel',
            code,
          ),
      )
  })
  return within(session, ready, 24000, '建立 SSH 隧道')
}

async function open(session) {
  await checkForwards(session)
  const { startService, autoPort } = session.profile
  const { port, started } = autoPort ? await discover(session) : session.profile
  const local = (await tunnel(session, port)) || (await tunnel(session, port))
  if (!local) throw fail('TUNNEL_IN_USE', '本机 SSH 转发端口被占用，请重试。', 'tunnel')
  const origin = 'http://' + LOOPBACK + ':' + local
  const headers = {}
  const check = () => probe(origin, headers, session.signal)
  session.progress('health', port)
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
    if (!session.refusals) throw resetError(false)
    const count = session.refusals
    version = await check()
    if (!version) {
      await pause(150, null, { signal: session.signal })
      if (session.refusals === count) throw resetError(false)
      session.progress('launch', port)
      const command = ssh(session, ['-o', 'ClearAllForwardings=yes'], 'sh -s')
      command.closed.then(({ code, diagnostic }) => {
        if (diagnostic) session.fail(diagnostic)
        else if (code === 255)
          session.fail(
            fail('SSH_EXIT', '启动程序所在的 SSH 会话异常退出，请检查服务状态。', 'launch', code),
          )
        else if (code === 101) session.fail(missingLauncher())
        else if (code !== 0 && code !== 102) session.fail(launchFailed(code))
      })
      command.child.stdin.write(launcher(session, port) + START)
      session.progress('health', port)
      const deadline = Date.now() + 35000
      while (!version && Date.now() < deadline) {
        await pause(400, null, { signal: session.signal })
        version = await check()
      }
      if (!version) throw launchTimeout()
    }
  }
  if (!version) throw resetError(session.refusals > 0)
  session.signal.throwIfAborted()
  session.progress('monitor', port)
  let failures = 0
  const monitor = async () => {
    if (session.signal.aborted) return
    const count = session.refusals
    let failure
    try {
      if (!(await check())) failure = resetError(session.refusals > count)
    } catch (error) {
      failure =
        error instanceof ConnectionError
          ? error
          : healthError('HEALTH_REQUEST', '无法检查 OpenCode 服务。')
    }
    if (session.signal.aborted) return
    failures = failure ? failures + 1 : 0
    if (failures >= 3)
      return session.fail(
        fail(failure.reason, '健康检查连续 3 次失败。' + failure.message, 'monitor'),
      )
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
  session.controller.abort(cancelled(session.stage))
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
      progress: (stage, port) => {
        if (controller.signal.aborted || this.#session !== session) return
        session.stage = stage
        this.emit('stage', port ? { stage, port } : { stage })
      },
      fail: (error) => {
        if (controller.signal.aborted || this.#session !== session) return
        controller.abort(error)
        if (session.online) {
          this.#session = undefined
          void dispose(session)
          this.emit('offline', error)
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
        throw reason instanceof ConnectionError
          ? reason
          : fail('SSH_FAILED', 'SSH 连接失败，请检查连接设置。', session.stage)
      })
    return session.result
  }
  // Independent of the HTTP tunnel and its health monitor. A launcher can
  // fork and exit, so the SSH child PID cannot identify the actual listener.
  async stopService(input, restart = false) {
    const profile = profileOf({ ...input, startService: restart })
    if (!profile.port) throw fail('INVALID_PORT', '请先连接服务或指定服务端口。')
    const session = this.#begin(profile)
    try {
      await session.ready
      let preflight = ''
      if (restart) {
        await checkForwards(session)
        preflight = launcher(session) + findLauncher
      }
      session.progress('stop', profile.port)
      const control = ssh(session, ['-o', 'ClearAllForwardings=yes'], 'sh -s')
      control.child.stdin.end(
        'set -eu\n' +
          preflight +
          "exec python3 -I - <<'OPENCODE_STOP'\n" +
          stopScript(profile.port) +
          '\nOPENCODE_STOP\n',
      )
      const { code, diagnostic } = await within(session, control.closed, 30000, '停止远端服务')
      session.signal.throwIfAborted()
      if (diagnostic) throw diagnostic
      if (code === 101) throw missingLauncher()
      if (code === 255)
        throw fail('SSH_EXIT', '停止服务时 SSH 连接中断，请检查服务状态。', 'stop', code)
      try {
        stopResult(code)
      } catch (error) {
        // stopResult only emits fixed descriptions of the control script's exits.
        throw fail('STOP_FAILED', error.message, 'stop', code)
      }
    } catch (error) {
      throw error instanceof ConnectionError
        ? error
        : fail('STOP_FAILED', '停止服务失败，请检查连接和服务状态。', 'stop')
    } finally {
      if (this.#session === session) this.#session = undefined
      await dispose(session)
    }
  }
  runAgent(request, onLine, signal) {
    const session = this.#session
    if (!session?.online || session.signal.aborted)
      throw fail('OFFLINE', '请先连接远端服务', 'tunnel')
    return runAgentProcess(
      (command, options) => ssh(session, ['-o', 'ClearAllForwardings=yes'], command, options),
      { ...request, candidates: session.binaries?.[request.argv[0]] },
      onLine,
      AbortSignal.any([session.signal, signal]),
    )
  }
  async pluginFile(request) {
    const session = this.#session
    if (!session?.online || session.signal.aborted)
      throw fail('OFFLINE', '请先连接远端服务', 'tunnel')
    const input = pluginInput(request)
    let output = ''
    const command = ssh(session, ['-o', 'ClearAllForwardings=yes'], 'python3 -I -', {
      onOutput: (line) => (output += line + '\n'),
      outputLimit: maxReply,
    })
    try {
      command.child.stdin.end(input)
      const { code, diagnostic } = await within(session, command.closed, 30000, '访问远端插件文件')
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

module.exports = { SshConnection, ConnectionError }
