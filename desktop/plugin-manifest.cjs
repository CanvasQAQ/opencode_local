'use strict'

// This module is shared by the desktop host and the standalone packager.
// Only explicitly supported metadata crosses into the renderer.
const permissions = {
  'project.read': '读取项目信息',
  'session.read': '读取会话信息',
  'message.read': '读取消息',
  'composer.read': '读取草稿',
  'composer.write': '修改草稿',
  storage: '保存插件数据',
  'notification.send': '发送通知',
  events: '订阅客户端事件',
  theme: '读取主题',
  'file.read': '读取项目文件',
  'file.save': '保存文件',
  'host.read': '读取当前 SSH 主机信息与指定文件',
  'host.exec': '在当前 SSH 主机执行指定命令',
  'host.network': '从当前 SSH 主机请求指定网址',
  'permission.read': '查看审批请求',
  'permission.reply': '回复审批请求',
}
const locations = [
  'composer.toolbar',
  'message.context',
  'session.context',
  'sidebar.panel',
  'inspector.panel',
  'permission.actions',
  'page',
]
const conditions = [
  'session.exists',
  'message.user',
  'message.assistant',
  'selection.exists',
  'project.exists',
]
const validID = (id) =>
  typeof id === 'string' &&
  /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(id) &&
  !Object.hasOwn(Object.prototype, id) &&
  id !== 'prototype'

function check(condition, message = '插件与当前客户端不兼容') {
  if (!condition) throw Error(message)
}
function label(text, limit) {
  check(
    typeof text === 'string' &&
      text.trim() &&
      text.length <= limit &&
      !/[\p{Cc}\p{Cf}]/u.test(text),
    '插件名称或描述无效',
  )
  return text.trim()
}
function enumList(values, allowed) {
  check(
    Array.isArray(values) &&
      values.every((value) => allowed.includes(value)) &&
      new Set(values).size === values.length,
    '插件声明了无效或重复的权限或菜单位置',
  )
  return values
}
function namedList(values, field, normalize) {
  check(Array.isArray(values) && values.length <= 100, '插件声明的条目过多或格式有误')
  const seen = new Set()
  return values.map((value) => {
    const id = value?.[field]
    check(validID(id) && !seen.has(id), '插件命令或设置标识无效或重复')
    seen.add(id)
    return normalize(value)
  })
}

const hostPermissions = ['host.read', 'host.exec', 'host.network']
const hostObject = (value) => value && Object.getPrototypeOf(value) === Object.prototype
const bytes = (value) => new TextEncoder().encode(value).length

function hostFields(value, names) {
  check(hostObject(value) && Object.keys(value).every((key) => names.includes(key)), '主机参数无效')
}

function hostText(value, max) {
  check(
    typeof value === 'string' &&
      value.length <= max &&
      value.isWellFormed() &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),
    '主机参数无效或过长',
  )
  return value
}

function hostPath(value) {
  const path = hostText(value, 512)
  check(
    path &&
      path.trim() === path &&
      !path.split('/').includes('..') &&
      (!path.startsWith('~') || path.startsWith('~/')),
    '主机路径无效',
  )
  return path
}

function hostCommand(value) {
  hostFields(value, ['program', 'args'])
  const { program, args = [] } = value
  hostPath(program)
  check(program.includes('/') || /^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(program), '主机程序名无效')
  check(Array.isArray(args) && args.length <= 32, '主机命令参数无效')
  return { program, args: Array.from(args, (arg) => hostText(arg, 1024)) }
}

function hostEndpoint(value) {
  hostFields(value, ['url', 'method'])
  const { url, method = 'GET' } = value
  hostText(url, 2048)
  check(
    /^https?:\/\/[^/?#@]+(?:[/?]|$)/.test(url) &&
      !/[\s#\\]/u.test(url) &&
      URL.canParse(url) &&
      (method === 'GET' || method === 'POST'),
    '主机请求必须指定有效的 HTTP(S) 网址和 GET 或 POST 方法',
  )
  return { url, method }
}

function hostDeclaration(input, grants) {
  hostFields(input, ['files', 'commands', 'requests'])
  function list(entries = [], normalize) {
    check(Array.isArray(entries) && entries.length <= 16, '每类主机资源最多声明 16 项')
    const result = Array.from(entries, normalize)
    check(new Set(result.map((row) => JSON.stringify(row))).size === result.length, '主机资源重复')
    return result
  }
  const host = {
    files: list(input.files, hostPath),
    commands: list(input.commands, hostCommand),
    requests: list(input.requests, hostEndpoint),
  }
  check(!host.files.length || grants.includes('host.read'), '指定主机文件需要 host.read 权限')
  check(!!host.commands.length === grants.includes('host.exec'), '主机命令与 host.exec 权限不匹配')
  check(
    !!host.requests.length === grants.includes('host.network'),
    '主机网址与 host.network 权限不匹配',
  )
  check(bytes(JSON.stringify(host)) <= 4096, '主机资源声明超过 4096 字节')
  return host
}

// Remote clients own routing, framing and redirects. Authorization is allowed
// for APIs, but the worker never inherits browser cookies or proxy settings.
// prettier-ignore
const forbiddenHeaders = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'trailer', 'te',
  'keep-alive', 'expect', 'cookie', 'cookie2', 'origin', 'referer', 'forwarded', 'via',
  'x-real-ip', 'x-http-method', 'x-http-method-override', 'x-method-override',
  'x-original-url', 'x-rewrite-url',
])
function hostHeaders(input = {}) {
  check(hostObject(input) && Object.keys(input).length <= 32, '主机请求头无效或过多')
  const names = new Set()
  let total = 0
  for (const [name, value] of Object.entries(input)) {
    check(typeof value === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(name), '主机请求头无效')
    total += name.length + value.length + 4
    check(total <= 16384, '主机请求头过长')
    const key = name.toLowerCase()
    check(
      !forbiddenHeaders.has(key) &&
        !/^(proxy-|sec-|x-forwarded-)/.test(key) &&
        !names.has(key) &&
        !Object.hasOwn(Object.prototype, key) &&
        /^[\x20-\x7e]*$/.test(value),
      '主机请求头无效或不允许使用',
    )
    names.add(key)
  }
  return { ...input }
}

// Validate in both the renderer and main process. Never forward a worker-supplied
// program, argv, path or URL that was not in the installed manifest.
function validateHostRequest(plugin, method, args) {
  const { permissions: grants, host } = plugin
  check(host && hostPermissions.some((p) => grants.includes(p)), '插件未获得主机权限')
  check(Array.isArray(args) && args.length <= 2, '主机参数无效')
  const [target, options] = args
  switch (method) {
    case 'host.current':
    case 'host.authorize':
      check(!args.length, '主机参数无效')
      if (method === 'host.authorize')
        check(
          host.files.length || host.commands.length || host.requests.length,
          '插件未声明需要授权的主机资源',
        )
      return { op: method.slice(5) }
    case 'host.readText':
    case 'host.stat':
      check(
        grants.includes('host.read') && args.length === 1 && host.files.includes(target),
        '未声明此主机文件或缺少 host.read 权限',
      )
      return { op: method.slice(5), path: target }
    case 'host.exec': {
      const command = hostCommand({ program: target, args: options })
      check(
        grants.includes('host.exec') &&
          host.commands.some(
            (c) =>
              c.program === command.program &&
              c.args.length === command.args.length &&
              c.args.every((arg, i) => arg === command.args[i]),
          ),
        '未声明此主机命令或缺少 host.exec 权限',
      )
      return { op: 'exec', ...command }
    }
    case 'host.fetch': {
      const init = options === undefined ? {} : options
      hostFields(init, ['method', 'headers', 'body'])
      const endpoint = hostEndpoint({ url: target, method: init.method })
      check(
        grants.includes('host.network') &&
          host.requests.some((r) => r.url === endpoint.url && r.method === endpoint.method),
        '未声明此主机请求或缺少 host.network 权限',
      )
      const request = { op: 'fetch', ...endpoint, headers: hostHeaders(init.headers) }
      const { body } = init
      if (body !== undefined) {
        check(
          endpoint.method === 'POST' &&
            typeof body === 'string' &&
            body.length <= 65536 &&
            body.isWellFormed() &&
            bytes(body) <= 65536,
          '仅 POST 支持请求正文，最多 64 KiB',
        )
        request.body = body
      }
      return request
    }
    default:
      throw Error('未知的主机操作')
  }
}

function validateManifest(manifest) {
  check(manifest && typeof manifest === 'object')
  const { api, id, name, version, description } = manifest
  check(api === 1 || api === 2)
  check(validID(id), '插件标识无效')
  check(
    typeof version === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version),
    '插件版本号应为三段数字',
  )
  const base = { api, id, name: label(name, 64), version }
  if (description !== undefined) base.description = label(description, 500)
  if (manifest.host !== undefined) check(api === 2 && (manifest.runtime ?? 'worker') === 'worker')
  if (manifest.server !== undefined) {
    const server = manifest.server
    check(
      api === 2 && (manifest.runtime ?? 'worker') === 'worker' && server?.entry === 'server.js',
      '服务端插件必须使用 API 2 和独立的 server.js',
    )
    const settings = namedList(server.settings ?? [], 'key', ({ key, title, type }) => {
      check(type === 'modelLimits', '服务端设置类型无效')
      return { key, title: label(title, 80), type }
    })
    check(settings.length <= 1, '服务端插件最多支持一组模型规则')
    base.server = { entry: 'server.js', settings }
    const { imageLimitKey } = server
    if (imageLimitKey !== undefined) {
      check(
        settings.some((s) => s.key === imageLimitKey),
        '未声明图片限制设置',
      )
      base.server.imageLimitKey = imageLimitKey
    }
  }

  // API 1 predates the runtime field. Only the approval plugin uses the React bridge.
  if (api === 1) {
    check(id === 'permission-review')
    return {
      ...base,
      runtime: 'native',
      permissions: ['permission.read', 'permission.reply', 'storage'],
      commands: [],
      settings: [],
    }
  }
  const { runtime = 'worker', commands = [], settings = [] } = manifest
  check(runtime === 'worker' || runtime === 'native')
  check((runtime === 'native') === (id === 'permission-review'))
  const requested = enumList(manifest.permissions, Object.keys(permissions))
  if (requested.some((p) => hostPermissions.includes(p))) {
    check(runtime === 'worker', '仅普通插件支持主机权限')
    base.host = hostDeclaration(manifest.host === undefined ? {} : manifest.host, requested)
  } else check(manifest.host === undefined, '主机资源需要对应的主机权限')
  check(
    !requested.includes('permission.reply') || requested.includes('permission.read'),
    '回复审批前必须同时声明读取审批的权限',
  )
  return {
    ...base,
    runtime,
    permissions: requested,
    commands: namedList(commands, 'id', ({ id, title, icon, when, menu = [], pinned = false }) => {
      check(icon === undefined || validID(icon), '插件图标名称无效')
      check(when === undefined || conditions.includes(when), '插件命令显示条件无效')
      const places = enumList(menu, locations)
      check(
        typeof pinned === 'boolean' && (!pinned || places.includes('composer.toolbar')),
        '只能固定输入框工具栏命令',
      )
      return { id, title: label(title, 80), icon, when, menu: places, pinned }
    }),
    settings: namedList(settings, 'key', ({ key, title, type, default: initial }) => {
      check(type === 'text' || type === 'boolean', '插件设置类型无效')
      check(
        initial === undefined ||
          (type === 'boolean'
            ? typeof initial === 'boolean'
            : typeof initial === 'string' && initial.length <= 4096),
        '插件设置默认值无效',
      )
      return {
        key,
        title: label(title, 80),
        type,
        default: initial ?? (type === 'text' ? '' : false),
      }
    }),
  }
}

module.exports = { validateManifest, validateHostRequest, validID, permissions }
