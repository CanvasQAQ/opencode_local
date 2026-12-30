'use strict'

const { isSafeRequest, causeDetails } = require('./gateway-diagnostics.cjs')

// Both the view and the clipboard are built from these typed facts. Never
// copy event text, exception messages or arbitrary keys into either surface.
const choice =
  (...values) =>
  (value) =>
    values.includes(value) ? value : undefined
const integer = (min, max) => (n) =>
  Number.isSafeInteger(n) && n >= min && n <= max ? n : undefined
const flag = choice(true, false)
const port = integer(1, 65535)
const ms = integer(0, 86400000)
const timestamp = (value) =>
  integer(0, 253402300799999)(value) !== undefined ? new Date(value).toISOString() : undefined
const status = integer(100, 599)
const version = (value) =>
  typeof value === 'string'
    ? /^v?(\d{1,6}\.\d{1,6}\.\d{1,6})(?:[-+][a-zA-Z0-9._+-]{1,64})?$/.exec(value)?.[1]
    : undefined
const scheme = (value) =>
  value === null ? 'none' : choice('Basic', 'Bearer', 'Digest', 'Other')(value)
const health = { port, status, scheme, version, healthy: flag }
const listener = {
  pid: integer(1, 4194304),
  port,
  owner: choice('current', 'other', 'unknown'),
  runtime: choice('native', 'node', 'bun', 'unknown'),
  mode: choice('serve', 'web', 'other', 'unknown'),
  loopback: flag,
  auth: flag,
}
const options = {
  startedAt: timestamp,
  appVersion: version,
  platform: choice('darwin', 'win32', 'linux'),
  timeout: integer(1, 3600),
  userSet: flag,
  sshPort: port,
  autoPort: flag,
  resume: choice(true, 'managed'),
  port,
  startService: flag,
  prefixSet: flag,
  previousPort: port,
  previousUserChanged: flag,
}
const stages = {
  config: ['读取本机 SSH 配置', { port, userMatches: flag, proxy: flag }],
  compare: [
    '对比留空用户名时的 SSH 配置',
    {
      sameUser: flag,
      sameHost: flag,
      samePort: flag,
      sameIdentity: flag,
      sameProxy: flag,
      port,
    },
  ],
  login: [
    '核对 SSH 登录环境',
    { userMatches: flag, python: flag, opencode: flag, auth: flag, usernameSet: flag },
  ],
  discovery: [
    '确定远端服务端口',
    { port, source: choice('manual', 'saved', 'managed', 'default') },
  ],
  tunnel: ['建立临时 SSH 隧道', { localPort: port, port }],
  health: [
    '检查 OpenCode 状态',
    { ...health, attempt: integer(1, 99), cause: (key) => (causeDetails(key) ? key : undefined) },
  ],
  events: ['检查全局事件订阅', { status }],
  inspect: ['核对远端监听和服务状态', { partial: flag }],
  cleanup: ['清理临时连接', {}],
}
const reasons = {
  INVALID_PROFILE: '请检查连接设置是否完整。',
  INVALID_HOST: '检查 SSH 主机名、地址或别名。',
  INVALID_PORT: '端口应为 1 到 65535 之间的整数。',
  INVALID_USER: '检查 SSH 用户名格式。',
  INVALID_PREFIX: '检查启动前缀格式。',
  SSH_CONFIG: '无法读取 SSH 配置，请检查本机配置文件。',
  SSH_EXTRA_FORWARD: 'SSH 配置含额外转发，请使用仅含连接设置的别名。',
  SSH_MISSING: '未找到系统 OpenSSH 客户端。',
  SSH_SPAWN: '无法启动系统 OpenSSH，请检查安装和执行权限。',
  SSH_PIPE: '读取本机 SSH 输出失败，请检查 OpenSSH 客户端和连接状态。',
  SSH_PERMISSIONS: '检查本机 SSH 配置文件的所有者和权限。',
  SSH_KEY_CHANGED: '主机密钥发生变化，请先向管理员核实指纹。',
  SSH_HOST_KEY: '主机密钥验证失败，请核实主机指纹。',
  SSH_AUTH: 'SSH 认证失败，请检查用户名、密钥和 SSH agent。',
  SSH_AUTH_LIMIT: 'SSH 认证尝试过多，请核对身份文件配置。',
  SSH_KEY: '无法读取 SSH 密钥，请检查密钥格式和文件权限。',
  SSH_SIGN: 'SSH 签名失败，请检查 SSH agent 和密钥解锁状态。',
  SSH_DNS: '无法解析 SSH 主机，请核对主机名或别名。',
  SSH_REFUSED: 'SSH 连接被拒绝，请核对 SSH 端口和服务状态。',
  SSH_UNREACHABLE: '无法到达 SSH 主机，请检查网络和路由。',
  SSH_TIMEOUT: 'SSH 超时，请检查网络、端口和连接等待时间。',
  SSH_NEGOTIATION: 'SSH 协商失败，请检查两端支持的算法。',
  SSH_RESET: 'SSH 连接被重置，请检查网络和远端 SSH 服务。',
  SSH_CLOSED: '对端关闭了 SSH 连接。',
  SSH_EXIT: 'SSH 异常退出，请检查远端登录环境。',
  SSH_FAILED: 'SSH 连接失败，请检查连接配置。',
  SSH_OUTPUT_LIMIT: '远端响应过大，请检查登录环境。',
  SSH_FORWARD: 'SSH 转发被拒绝，请确认服务端允许端口转发。',
  TUNNEL_BIND: '本机无法绑定临时转发端口。',
  TUNNEL_IN_USE: '本机临时转发端口被占用。',
  TUNNEL_CLOSED: 'SSH 隧道已关闭，请检查 SSH 连接状态。',
  TUNNEL_REFUSED: '本机转发端口拒绝连接。',
  DISCOVERY_EMPTY: '当前账号下未发现可复用的 OpenCode 服务。诊断不会启动服务。',
  DISCOVERY_MULTIPLE: '发现多个服务，请核对后指定 OpenCode 端口。',
  DISCOVERY_PYTHON: '自动发现需要远端能运行 python3。',
  DISCOVERY_RESPONSE: '远端未返回唯一有效的端口。',
  DISCOVERY_FAILED: '无法自动选择端口，请核对远端服务。',
  SERVICE_REFUSED: '远端端口拒绝连接，请确认服务正在监听。',
  SERVICE_MOVED: '原端口不可用，重试时请确认是否切换到新端口。',
  HEALTH_TIMEOUT: '等待服务状态超时，请对比远端直查结果。',
  HEALTH_RESET: '收到状态回复前连接被重置。',
  HEALTH_TRUNCATED: '服务状态回复中途断开。',
  HEALTH_REQUEST: '无法通过 SSH 隧道读取服务状态。',
  HEALTH_PROTOCOL: '回复不符合 OpenCode 协议，请核对端口。',
  HEALTH_SIZE: '状态回复过大，请核对端口。',
  HEALTH_VERSION: '服务版本不兼容，请使用 OpenCode 1.x。',
  HEALTH_UNHEALTHY: 'OpenCode 报告服务异常，请检查远端日志。',
  HEALTH_AUTH: '服务拒绝访问，请检查 HTTP 认证和权限。',
  HEALTH_HTTP: '服务状态接口返回错误，请核对服务端口和日志。',
  EVENTS_UNSUPPORTED: '服务可能不支持全局事件，正常连接时可按项目订阅。',
  RESPONSE_TYPE: '事件接口未返回事件流。',
  ETIMEDOUT: '等待响应超时。',
  NETWORK_ERROR: '连接中断，请检查 SSH 转发和远端服务。',
  ECONNRESET: '连接被重置。',
  ECONNREFUSED: '目标端口拒绝连接。',
  INSPECTION_UNAVAILABLE: '无法核实远端监听详情，请检查远端权限和 python3。',
  TEST_FAILED: '未能完成此项检查。',
  CANCELLED: '检查已取消。',
}

const checks = {
  MULTIPLE_LISTENERS: '同一端口有多个监听记录，请确认目标服务。',
  MANAGED_MISMATCH: '管理标记与实际监听进程不一致，请核对远端服务。',
  PORT_BUSY: '远端端口已被占用，请核对监听程序。',
  ADDRESS: '服务监听地址不符合自动发现要求。',
  SOCKET: '监听记录缺少有效标识，无法查找对应进程。',
  NO_OWNER: '当前账号下找不到对应的监听进程。',
  MULTIPLE_OWNERS: '多个进程共用同一端口，无法确定目标。',
  SYSTEM_PROCESS: '该端口正由系统主进程使用。',
  START_TIME: '无法核实进程启动时间。',
  PROCESS_CHANGED: '检查期间进程发生变化。',
  NOT_OPENCODE: '无法确认该端口上运行的是 OpenCode。',
  PORT_ARGUMENT: '无法核实服务的启动端口。',
  PORT_MISMATCH: '监听端口与启动端口不一致。',
  CHECK_FAILED: '无法确认监听进程，请核对远端服务及所属账号。',
  OTHER_USER: '监听进程属于其他账号，请核对服务端口。',
  UNVERIFIED_USER: '无法核实监听进程的所属账号。',
  PERMISSION: '权限不足，无法确认监听进程。',
  PROC: '无法读取远端端口列表。',
  LISTENER_CHANGED: '检查期间监听记录发生变化。',
  PORT_REUSED: '原端口正由另一个进程使用。',
}
// prettier-ignore
const previous = new Set([
  'LAUNCH_MISSING', 'LAUNCH_TIMEOUT', 'LAUNCH_EXIT', 'STOP_FAILED', 'DISCOVERY_PROCESS',
  'DUPLICATE_SERVICE', 'SERVICE_CHECK', 'CONNECTION_FAILED', 'DISCONNECTED', 'OFFLINE',
  'EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'EPIPE', 'STREAM_CLOSED', 'WS_HANDSHAKE',
])
function reason(value) {
  if (typeof value !== 'string') return
  if (Object.hasOwn(reasons, value) || previous.has(value) || /^HTTP_[1-5]\d\d$/.test(value))
    return value
  const key = /^(?:DISCOVERY|STOP)_([A-Z_]+)$/.exec(value)?.[1]
  if (Object.hasOwn(checks, key)) return value
}

function fields(input, schema) {
  const result = {}
  for (const [key, parse] of Object.entries(schema)) {
    const value = parse(input?.[key])
    if (value !== undefined) result[key] = value
  }
  return result
}

function sanitize(step) {
  const stage = step?.stage
  if (typeof stage !== 'string' || !Object.hasOwn(stages, stage)) return
  const data = fields(step, {
    state: choice('running', 'ok', 'warning', 'error', 'skipped', 'cancelled'),
    offsetMs: ms,
    durationMs: ms,
    exitCode: integer(0, 255),
    reason,
    ...stages[stage][1],
  })
  if (!data.state) return
  const item = { stage, ...data }
  if (stage === 'inspect') {
    item.services = Array.isArray(step.services)
      ? step.services
          .slice(0, 32)
          .map((raw) => {
            const service = fields(raw, listener)
            if (service.owner !== 'current' || !service.pid) delete service.auth
            return service
          })
          .filter((s) => s.port || s.pid)
      : []
    if (Array.isArray(step.services) && step.services.length > 32) item.partial = true
    const direct = fields(step.health, {
      ...health,
      durationMs: ms,
      error: choice('timeout', 'refused', 'reset', 'protocol', 'network'),
    })
    if (direct.port) item.direct = direct
  }
  return item
}

const join = (...parts) => parts.filter(Boolean).join(' · ')
const yesNo = (value, yes, no) => (value === undefined ? '' : value ? yes : no)
const unavailable = {
  timeout: '超时',
  refused: '连接被拒绝',
  reset: '连接被重置',
  protocol: '协议不符',
  network: '网络异常',
}
function response(s) {
  return join(
    s.port && '端口 ' + s.port,
    s.status && 'HTTP ' + s.status,
    s.scheme === 'Other'
      ? '其他认证方式'
      : s.scheme === 'none'
        ? s.status === 401 && '未声明认证方式'
        : s.scheme,
    s.version && 'OpenCode ' + s.version,
    yesNo(s.healthy, '服务正常', '服务异常'),
    s.error && unavailable[s.error],
  )
}
function listening(s) {
  const owner = { current: '当前 SSH 账号', other: '其他账号' }[s.owner] || '所属账号未知'
  return join(
    s.port ? '端口 ' + s.port : '未确认监听端口',
    s.pid ? 'PID ' + s.pid : '进程未知',
    owner,
    ['serve', 'web'].includes(s.mode) && 'OpenCode ' + s.mode,
    { native: '原生程序', node: 'Node.js', bun: 'Bun' }[s.runtime],
    yesNo(s.loopback, '回环监听', '非回环监听'),
    yesNo(s.auth, '进程已设服务密码变量', '未检测到服务密码变量'),
  )
}
function describe(s) {
  if (s.state === 'skipped')
    return (
      {
        tunnel: '没有可用的目标端口。',
        health: '未建立隧道，未发送状态查询。',
        events: '状态查询未通过，未尝试订阅。',
        inspect: '远端 python3 不可用，未检查进程。',
      }[s.stage] || ''
    )
  switch (s.stage) {
    case 'config':
      return join(
        s.port && '生效端口 ' + s.port,
        yesNo(s.userMatches, '账号与填写值一致', '账号与填写值不同'),
        yesNo(s.proxy, '已配置代理', '未配置代理'),
      )
    case 'compare': {
      const names = {
        sameUser: '账号',
        sameHost: '目标主机',
        samePort: '端口',
        sameIdentity: '身份配置',
        sameProxy: '代理',
      }
      const groups = (value) =>
        Object.keys(names)
          .filter((key) => s[key] === value)
          .map((key) => names[key])
          .join('、')
      const same = groups(true),
        different = groups(false)
      return join(
        different && different + '不同',
        same && same + '相同',
        s.port && '留空时端口 ' + s.port,
        '仅对比本机配置，未另行登录',
      )
    }
    case 'login':
      return join(
        yesNo(s.userMatches, '远端账号与生效配置一致', '远端账号与生效配置不同'),
        yesNo(s.python, '可用 python3', '未检测到 python3'),
        yesNo(s.opencode, 'PATH 中有 opencode', 'PATH 中未找到 opencode'),
        yesNo(s.auth, '登录环境已设服务密码变量', '登录环境未检测到服务密码变量'),
        yesNo(s.usernameSet, '已设服务用户名变量', '未检测到服务用户名变量'),
      )
    case 'discovery':
      return join(
        s.port && '端口 ' + s.port,
        {
          manual: '手动指定，跳过自动发现',
          saved: '原连接记录',
          managed: '客户端管理的服务',
          default: '默认端口',
        }[s.source],
      )
    case 'tunnel':
      return join(s.localPort && '本机端口 ' + s.localPort, s.port && '远端端口 ' + s.port)
    case 'health':
      return join('GET /global/health', s.attempt && '第 ' + s.attempt + ' 次', response(s))
    case 'events':
      return join(
        'GET /global/event',
        s.status && 'HTTP ' + s.status,
        s.state === 'ok' && '已确认事件流并关闭订阅',
      )
    case 'inspect':
      return [
        s.direct &&
          join(
            '远端直查',
            response(s.direct),
            s.direct.durationMs != null && s.direct.durationMs + ' ms',
          ),
        ...s.services.map(listening),
        s.partial && '部分检查未完成，列表可能不完整。',
        !s.services.length && s.state === 'ok' && !s.partial && '未发现可见的相关进程。',
      ]
        .filter(Boolean)
        .join('\n')
    case 'cleanup':
      return s.state === 'ok' ? '已结束本次诊断使用的临时连接。' : ''
  }
}

function issue(s) {
  if (s.state !== 'error' && s.state !== 'warning') return ''
  if (s.stage === 'login' && s.reason === 'INSPECTION_UNAVAILABLE')
    return '无法读取登录环境，仍可尝试建立隧道。'
  if (s.stage === 'inspect' && !s.reason && (s.direct || s.partial)) return ''
  if (s.status === 401) return '此请求未发送 HTTP 凭据，服务要求认证。'
  if (s.status === 403) return '服务拒绝访问，请核对访问权限。'
  if (s.cause) return causeDetails(s.cause).join('')
  if (s.stage === 'events' && [404, 405, 501].includes(s.status)) return reasons.EVENTS_UNSUPPORTED
  if (s.stage === 'health' && s.status === 404) return '未找到状态接口，请核对 OpenCode 端口。'
  if (s.stage === 'health' && s.status === 500)
    return '服务已应答，请按本次检查时间查看远端 OpenCode 日志。'
  if (s.stage === 'discovery' && !reasons[s.reason])
    return checks[s.reason?.slice('DISCOVERY_'.length)] || checks.CHECK_FAILED
  return reasons[s.reason] || (s.status ? '请检查远端服务日志。' : '未能完整核实此项。')
}

function checkAccount(meta, compare, health, inspect) {
  const listeners = inspect?.services.filter((s) => health.port && s.port === health.port)
  if (listeners?.length === 1 && listeners[0].owner === 'other')
    return '该端口由其他账号监听，请核对服务端口。'
  if (compare?.sameHost === false || compare?.samePort === false)
    return '填写用户名后 SSH 目标配置发生变化，请核对主机和端口。'
  if (compare?.sameUser === false)
    return '填写用户名会改变 SSH 配置中的登录账号，请核对该账号的服务端口。'
  if (meta.previousPort && health.port && meta.previousPort !== health.port)
    return '当前端口与原连接记录不同，请确认目标服务。'
  if (listeners?.length === 1 && listeners[0].auth)
    return '监听进程已设服务密码变量，请核对服务的 HTTP 认证设置。'
  if (compare?.sameUser === true)
    return '填写和留空时生效的 SSH 账号相同，请核对服务端口与认证设置。'
  return '请核对目标服务和 HTTP 认证设置。'
}

function conclusion(input, steps, result) {
  if (result === 'running') return '正在检查连接。'
  if (result === 'cancelled') return '已取消诊断。'
  const last = (stage) => steps.findLast((s) => s.stage === stage && s.state !== 'skipped')
  const health = last('health')
  const inspect = last('inspect')
  const direct = inspect?.direct?.port === health?.port ? inspect?.direct : undefined
  if (health?.status === 401) {
    const both = direct?.status === 401
    const next =
      direct?.status === 200
        ? '远端直查返回 HTTP 200，请核对隧道目标和服务是否变化。'
        : checkAccount(input, last('compare'), health, inspect)
    const auth =
      ['Basic', 'Bearer', 'Digest'].includes(health.scheme) &&
      (!both || direct.scheme === health.scheme)
        ? '（' + health.scheme + '）'
        : ''
    return (
      'SSH 已连通，' +
      (both ? '隧道和远端直查均' : '状态查询') +
      '返回 HTTP 401' +
      auth +
      '。SSH 用户名不会用作 HTTP 凭据。' +
      next
    )
  }
  const failed = steps.find((s) => s.state === 'error') || steps.find((s) => s.state === 'warning')
  if (failed) {
    if (failed.reason === 'HEALTH_TIMEOUT' && health?.state === 'ok')
      return '首次状态查询超时，后续查询已通过。'
    if (failed.stage === 'inspect' && !issue(failed)) {
      if (health?.state === 'ok' && direct?.status && direct.status !== 200)
        return '隧道状态查询通过，远端直查返回 HTTP ' + direct.status + '，请核对服务是否变化。'
      return '远端检查未能完整确认服务状态和监听进程。'
    }
    const detail =
      direct?.status === 200 && failed.stage === 'health'
        ? '远端直查返回 HTTP 200，请对比隧道和服务状态。'
        : issue(failed)
    const code = failed.status ? '（HTTP ' + failed.status + '）' : ''
    return (
      stages[failed.stage][0] +
      (failed.state === 'error' ? '失败' : '有异常') +
      code +
      '。' +
      detail
    )
  }
  if (input.resume === 'managed' && input.port && health?.port && input.port !== health.port)
    return (
      '原端口 ' +
      input.port +
      ' 不可用，托管服务端口 ' +
      health.port +
      ' 检查通过。重试时可确认是否切换。'
    )
  return result === 'ok' ? 'SSH 隧道和 OpenCode 状态检查通过。' : '未完成服务状态检查。'
}

const pairs = (data) =>
  Object.entries(data)
    .map(([k, v]) => k + '=' + v)
    .join(' ')

function regularAttempts(recent) {
  if (!Array.isArray(recent)) return []
  const stage = choice(
    ...Object.keys(stages),
    'connection',
    'retry',
    'stop',
    'launch',
    'monitor',
    'service',
    'request',
    'terminal',
    'agent',
  )
  const rows = recent
    .slice(-16)
    .map((entry) =>
      fields(entry, {
        at: timestamp,
        stage,
        reason,
        port,
        sshPort: port,
        exitCode: integer(0, 255),
        durationMs: ms,
        status,
        scheme,
        request: (value) => (isSafeRequest(value) ? '"' + value + '"' : undefined),
      }),
    )
    .filter((entry) => entry.stage && entry.at)
  return rows.length ? ['最近常规连接记录（不属于本次只读诊断）', ...rows.map(pairs)] : []
}

function outcome(input, steps) {
  const has = (state) => steps.some((s) => s.state === state)
  if (input.cancelled === true || has('cancelled')) return 'cancelled'
  if (input.finished !== true) return 'running'
  if (has('error')) return 'error'
  if (has('warning') || !steps.some((s) => s.stage === 'health' && s.state === 'ok'))
    return 'warning'
  return 'ok'
}

function buildReport(input = {}) {
  const meta = fields(input, options)
  const steps = Array.isArray(input.steps)
    ? input.steps.slice(0, 64).map(sanitize).filter(Boolean)
    : []
  let result = outcome(input, steps)
  if (
    result === 'ok' &&
    meta.resume === 'managed' &&
    meta.port &&
    steps.some((step) => step.stage === 'health' && step.port && step.port !== meta.port)
  )
    result = 'warning'
  const summary = conclusion(meta, steps, result)
  const durationMs = Math.max(0, ...steps.map((s) => (s.offsetMs || 0) + (s.durationMs || 0)))
  const lines = [
    'Align 只读连接诊断 · ' + summary,
    pairs({ result, durationMs, ...meta }),
    '未启动或停止服务，未发送 HTTP 凭据。SSH 使用 BatchMode 和严格主机密钥检查。',
    'auth / usernameSet 仅标记 OPENCODE_SERVER_PASSWORD / OPENCODE_SERVER_USERNAME 是否非空。',
  ]
  if (meta.userSet) lines.push('SSH 通过 -l 指定账号。留空对照只执行本机 ssh -G。')
  if (meta.autoPort && meta.previousUserChanged)
    lines.push('SSH 用户名填写值已变化，自动发现不会沿用原连接的端口提示。')
  const rows = steps.map((step, i) => {
    const { services, direct, ...data } = step
    const { stage, state, durationMs } = step
    const title = stages[stage][0]
    const advice = issue(step)
    const description = join(describe(step), advice, data.exitCode && '退出码 ' + data.exitCode)
    const endpoint = { health: 'GET /global/health', events: 'GET /global/event' }[stage]
    lines.push(
      i + 1 + '. ' + join(title, endpoint) + '  ' + pairs(data) + (advice ? '  ' + advice : ''),
    )
    if (direct) lines.push('   远端直查 GET /global/health  ' + pairs(direct))
    for (const service of services || [])
      lines.push((service.port ? '   监听  ' : '   进程  ') + pairs(service))
    return { stage, state, title, description, durationMs }
  })
  lines.push(...regularAttempts(input.recent))
  return { text: lines.join('\n'), summary, steps: rows, result }
}

module.exports = { buildReport }
