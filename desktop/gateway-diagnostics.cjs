'use strict'

// Shared by the renderer and the gateway. Only these fixed templates can leave
// this module. Never derive a label from a URL, parameter, error or response.
const actions = {
  'GET /global/health': '检查服务状态',
  'GET /global/event': '订阅全局事件',
  'GET /event': '订阅项目事件',
  'GET /path': '读取项目路径',
  'GET /project': '读取项目列表',
  'GET /session': '读取会话列表',
  'GET /experimental/session': '读取归档会话列表',
  'GET /session/status': '读取会话状态',
  'GET /session/:id': '读取会话信息',
  'GET /session/:id/message': '读取会话记录',
  'GET /session/:id/message/:id': '读取单条消息',
  'GET /session/:id/children': '读取子会话',
  'GET /session/:id/todo': '读取任务清单',
  'GET /session/:id/diff': '读取会话改动',
  'POST /session': '创建会话',
  'PATCH /session/:id': '修改会话',
  'DELETE /session/:id': '删除会话',
  'POST /session/:id/message': '发送消息',
  'POST /session/:id/prompt_async': '发送消息',
  'POST /session/:id/command': '执行会话命令',
  'POST /session/:id/shell': '执行 Shell 命令',
  'POST /session/:id/init': '初始化会话',
  'POST /session/:id/abort': '中止会话任务',
  'POST /session/:id/fork': '创建会话分支',
  'POST /session/:id/summarize': '压缩会话上下文',
  'POST /session/:id/share': '分享会话',
  'DELETE /session/:id/share': '取消分享会话',
  'DELETE /session/:id/message/:id': '删除消息',
  'PATCH /session/:id/message/:id/part/:id': '修改消息片段',
  'DELETE /session/:id/message/:id/part/:id': '删除消息片段',
  'GET /permission': '读取待审批请求',
  'POST /permission/:id/reply': '提交审批结果',
  'GET /question': '读取待回答问题',
  'POST /question/:id/reply': '提交回答',
  'POST /question/:id/reject': '跳过问题',
  'GET /config': '读取项目配置',
  'PATCH /config': '修改项目配置',
  'GET /global/config': '读取全局配置',
  'PATCH /global/config': '修改全局配置',
  'GET /config/providers': '读取模型配置',
  'GET /provider': '读取模型列表',
  'GET /agent': '读取 Agent 列表',
  'GET /command': '读取命令列表',
  'GET /skill': '读取技能列表',
  'GET /file': '读取目录内容',
  'GET /file/content': '读取文件内容',
  'GET /api/fs/read/:path': '读取远端文件',
  'GET /find': '搜索文件内容',
  'GET /find/file': '查找文件',
  'GET /find/symbol': '查找符号',
  'GET /vcs': '读取分支信息',
  'GET /vcs/diff': '读取项目改动',
  'POST /vcs/apply': '应用补丁',
  'POST /project/git/init': '初始化 Git',
  'GET /pty': '读取终端列表',
  'POST /pty': '创建终端',
  'PUT /pty/:id': '更新终端设置',
  'DELETE /pty/:id': '关闭终端',
  'POST /pty/:id/connect-token': '获取终端连接凭据',
  'GET /pty/:id/connect': '连接终端',
  'GET /api/pty/:id/connect': '连接终端',
  'GET /lsp': '读取语言服务状态',
  'GET /formatter': '读取格式化工具列表',
  'GET /mcp': '读取 MCP 状态',
  'POST /mcp': '添加 MCP 服务',
  'POST /mcp/:id/connect': '连接 MCP 服务',
  'POST /mcp/:id/disconnect': '断开 MCP 服务',
  'GET /experimental/worktree': '读取工作树列表',
  'POST /experimental/worktree': '创建工作树',
  'POST /experimental/worktree/reset': '重置工作树',
  'DELETE /experimental/worktree': '删除工作树',
  'POST /instance/dispose': '重新加载项目',
  'POST /global/upgrade': '升级服务',
}
const masks = Object.keys(actions)
  .filter((key) => key.includes(':'))
  .map((key) => [
    new RegExp('^' + key.replaceAll(':id', '[^/]+').replace(':path', '.+') + '$'),
    key,
  ])
const other = new Set([
  'GET /*',
  'HEAD /*',
  'POST /*',
  'PUT /*',
  'PATCH /*',
  'DELETE /*',
  'OPTIONS /*',
  'OTHER /*',
])

function isSafeRequest(request) {
  return typeof request === 'string' && (Object.hasOwn(actions, request) || other.has(request))
}

function requestInfo(method = 'GET', path) {
  const verb = method.toUpperCase()
  const key = verb + ' ' + path.split(/[?#]/, 1)[0]
  const fallback = verb + ' /*'
  const request = Object.hasOwn(actions, key)
    ? key
    : masks.find(([pattern]) => pattern.test(key))?.[1] ||
      (other.has(fallback) ? fallback : 'OTHER /*')
  return { request, action: actions[request] || '请求远端服务' }
}

const inspect = '按此时间和接口检查远端 OpenCode 日志。'
const reconnect = '检查 SSH 隧道和远端 OpenCode 服务状态。'
const entries = {
  400: ['服务端拒绝了请求参数。', '核对输入和 OpenCode 版本。'],
  401: ['服务端要求身份验证。', '检查远端服务的认证配置。'],
  403: ['服务端拒绝了这项操作。', '检查当前账号对项目或资源的访问权限。'],
  404: ['服务端未找到资源或接口。', '核对资源是否存在及服务版本是否支持该接口。'],
  409: ['操作与服务端当前状态冲突。', '刷新会话并核对正在运行的任务。'],
  413: ['请求内容超过服务端限制。', '缩短消息或减少附件。'],
  429: ['服务端限制了请求频率。', '检查服务配额，等待限流解除。'],
  500: ['远端服务已应答，无法从响应中确定内部错误的具体原因。', inspect],
  502: ['网关没有收到有效响应。', '检查 SSH 转发、远端代理和上游服务状态。'],
  503: ['远端服务暂不可用。', reconnect],
  504: ['远端网关等待上游响应超时。', '检查远端代理和上游服务状态。'],
  ECONNREFUSED: ['本机 SSH 转发端口拒绝连接。', reconnect],
  ECONNRESET: ['服务连接被重置。', reconnect],
  EPIPE: ['写入请求时连接中断。', reconnect],
  ETIMEDOUT: ['等待服务响应超时。', reconnect],
  RESPONSE_TYPE: ['服务返回的内容类型不受支持。', '检查远端端口是否指向 OpenCode 服务。'],
  STREAM_CLOSED: ['服务端结束了事件流。', '如反复中断，请检查远端服务和代理的超时设置。'],
  WS_HANDSHAKE: ['终端 WebSocket 握手响应无效。', '检查服务端和代理是否支持 WebSocket。'],
  NETWORK_ERROR: ['无法通过 SSH 隧道访问服务。', reconnect],
}

// Recognize OpenCode's named errors and a few explicit OS/database failures.
// Never search the rest of the payload (prompts, stack traces, responseBody).
const causes = {
  SessionNotFoundError: ['服务端未找到该会话。', '刷新会话列表，核对当前项目和服务端口。'],
  SessionBusyError: ['服务端报告会话正在运行。', '查看任务进度，等待当前任务结束。'],
  ProjectNotFoundError: ['服务端未找到该项目。', '检查项目目录是否仍存在于远端。'],
  MessageNotFoundError: ['服务端未找到该消息。', '刷新会话并核对消息是否存在。'],
  ProviderAuthError: ['服务端报告模型供应商认证失败。', '检查远端模型供应商的登录状态和凭据。'],
  ProviderNotFoundError: ['服务端未找到模型供应商。', '检查远端供应商配置。'],
  ProviderModelNotFoundError: ['服务端未找到指定模型。', '检查远端模型配置和可用模型列表。'],
  ContextOverflowError: ['服务端报告模型上下文超限。', '压缩会话上下文或缩短输入。'],
  InvalidRequestError: entries[400],
  ConfigInvalidError: ['服务端报告配置无效。', '检查远端 OpenCode 配置文件的格式和字段。'],
  ConfigJsonError: ['服务端无法解析配置文件。', '检查远端 OpenCode 配置的 JSON 语法。'],
  ENOENT: ['服务端找不到所需的路径或程序（ENOENT）。', '检查远端项目目录和所需程序是否存在。'],
  ENOTDIR: ['服务端报告路径不是目录（ENOTDIR）。', '核对远端项目目录。'],
  EACCES: ['服务端报告权限不足（EACCES）。', '检查远端服务账号的文件访问和执行权限。'],
  EPERM: ['服务端报告操作未获许可（EPERM）。', '检查远端服务账号的操作权限。'],
  ENOSPC: ['服务端报告存储空间不足（ENOSPC）。', '检查远端磁盘空间和可用文件节点。'],
  EROFS: ['服务端报告文件系统只读（EROFS）。', '检查远端存储的挂载状态。'],
  ECONNREFUSED: [
    '服务端报告连接目标拒绝访问（ECONNREFUSED）。',
    '检查远端依赖的服务是否正在监听。',
  ],
  ECONNRESET: ['服务端报告与目标的连接被重置（ECONNRESET）。', '检查远端网络和代理状态。'],
  ETIMEDOUT: ['服务端报告网络超时（ETIMEDOUT）。', '检查远端网络和上游服务状态。'],
  ENOTFOUND: ['服务端无法解析目标主机名（ENOTFOUND）。', '检查远端 DNS 和上游服务地址。'],
  SQLITE_BUSY: ['服务端报告数据库正被占用。', '检查是否有其他进程正在写入同一数据库。'],
  SQLITE_READONLY: ['服务端报告数据库只读。', '检查远端数据库及所在目录的写入权限。'],
  SQLITE_FULL: ['服务端报告数据库或磁盘空间已满。', '检查远端数据目录的可用空间。'],
  SQLITE_CANTOPEN: ['服务端无法打开数据库。', '检查远端数据目录是否存在及其读写权限。'],
}
function classify(data) {
  const error = data?.error ?? data
  for (const key of [error?.name, error?._tag, error?.code, error?.data?.code])
    if (typeof key === 'string' && Object.hasOwn(causes, key)) return causes[key]
  if (error?.name === 'APIError') {
    const status = error.data?.statusCode
    if (status === 401) return ['服务端报告上游 API 认证失败（HTTP 401）。', '检查远端 API 凭据。']
    if (status === 403)
      return ['服务端报告上游 API 拒绝访问（HTTP 403）。', '检查上游账号的访问权限。']
    if (status === 429) return ['服务端报告上游 API 限流（HTTP 429）。', entries[429][1]]
    if ([500, 502, 503, 504].includes(status))
      return ['服务端报告上游 API 返回服务器错误。', '检查上游服务状态和远端 OpenCode 日志。']
  }
  const message = error?.data?.message ?? error?.message ?? error
  return fromMessage(message) || (error !== data && fromMessage(data?.message))
}
function fromMessage(message) {
  if (typeof message !== 'string') return
  const prefix = message
    .slice(0, 256)
    .trim()
    .replace(/^(?:Error|SQLiteError):\s*/i, '')
  const key = /^(?:(?:connect|getaddrinfo|read|write) )?([a-zA-Z_]+)\b/.exec(prefix)?.[1]
  if (key && Object.hasOwn(causes, key)) return causes[key]
  if (/^permission denied\b/i.test(prefix)) return ['服务端报告操作被拒绝。', causes.EACCES[1]]
  if (/^no such file or directory\b/i.test(prefix))
    return ['服务端未找到文件或目录。', causes.ENOENT[1]]
  if (/^no space left on device\b/i.test(prefix))
    return ['服务端报告存储空间不足。', causes.ENOSPC[1]]
  if (/^database is locked\b/i.test(prefix)) return causes.SQLITE_BUSY
  if (/^unable to open database file\b/i.test(prefix)) return causes.SQLITE_CANTOPEN
}

function diagnosis({ request, action }, code, data) {
  const http = Number.isInteger(code)
  const reason = http ? 'HTTP_' + code : Object.hasOwn(entries, code) ? code : 'NETWORK_ERROR'
  const [detail, next] =
    (http && classify(data)) ||
    entries[http ? code : reason] ||
    (code >= 300 && code < 400
      ? ['远端服务返回重定向，已拒绝跟随。', '检查远端服务端口及代理配置。']
      : ['远端服务已应答，未能确认具体原因。', inspect])
  const caution = /^(?:GET|HEAD|OPTIONS) /.test(request)
    ? ''
    : action === '发送消息'
      ? '先核对会话记录和任务状态，避免重复发送。'
      : '先核对操作是否已生效，避免重复执行。'
  return {
    reason,
    message: action + '失败' + (http ? '（HTTP ' + code + '）' : ''),
    detail,
    hint: caution + next,
  }
}

// The diagnostic report may only include known names from this table.
function causeName(data) {
  const match = classify(data)
  return match && Object.keys(causes).find((key) => causes[key] === match)
}
function causeDetails(key) {
  if (typeof key === 'string' && Object.hasOwn(causes, key)) return causes[key]
}

module.exports = { requestInfo, isSafeRequest, diagnosis, causeName, causeDetails }
