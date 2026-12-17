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

function validateManifest(manifest, signed = false) {
  check(manifest && typeof manifest === 'object')
  const { api, id, name, version, description } = manifest
  check(api === 1 || api === 2)
  check(validID(id), '插件标识无效')
  check(
    typeof version === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version),
    '插件版本号应为三段数字',
  )
  const base = { api, id, name: label(name, 64), version, signed }
  if (description !== undefined) base.description = label(description, 500)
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

module.exports = { validateManifest, validID, permissions }
