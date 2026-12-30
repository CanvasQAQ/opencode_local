import lock from './permission-lock.cjs'
import { validateHostRequest } from '../desktop/plugin-manifest.cjs'
import { replyPermission } from './permission-reply.mjs'

// Nothing from the workspace crosses into a worker except these explicit projections.
export function sessionInfo(s) {
  if (!s) return null
  return { id: s.id, title: s.title || '', ...(s.parentID && { parentID: s.parentID }) }
}
export function messageInfo(d, m) {
  const text = (d.part[m.id] || [])
    .filter((p) => p.type === 'text' && !p.synthetic && !p.ignored)
    .map((p) => p.text)
    .join('\n')
  return { id: m.id, role: m.role, sessionID: m.sessionID, text }
}
export function permissionInfo(p) {
  const command = p.metadata?.command
  return {
    id: p.id,
    sessionID: p.sessionID,
    permission: p.permission,
    patterns: Array.isArray(p.patterns) ? p.patterns.filter((x) => typeof x === 'string') : [],
    ...(typeof command === 'string' && { command }),
  }
}
function pending(d) {
  return Object.values(d.permission)
    .flat()
    .filter((p) => !p.questions)
}
export function commandContext(
  plugin,
  { d, current },
  { session = current, message, selection, permission },
) {
  const can = (key) => plugin.permissions.includes(key)
  const context = {}
  if (session && can('session.read')) context.session = sessionInfo(session)
  if (message && can('message.read')) {
    context.message = messageInfo(d, message)
    if (selection) context.selection = selection
  }
  if (permission && can('permission.read')) context.permission = permissionInfo(permission)
  return context
}
export function matches(when, { session, message, selection }) {
  switch (when) {
    case 'session.exists':
      return !!session
    case 'message.user':
      return message?.role === 'user'
    case 'message.assistant':
      return message?.role === 'assistant'
    case 'selection.exists':
      return !!selection
    case 'project.exists':
    case undefined:
      return true
    default:
      return false
  }
}
const eventReads = new Map([
  ['session.changed', 'session.read'],
  ['session.created', 'session.read'],
  ['session.idle', 'session.read'],
  ['project.changed', 'project.read'],
  ['permission.requested', 'permission.read'],
  ['message.received', 'message.read'],
  ['settings.changed', null],
])
export function allowedEvent(p, name) {
  if (name === 'host.changed')
    return !!p.host && p.permissions.some((key) => key.startsWith('host.'))
  const key = eventReads.get(name)
  return p.permissions.includes('events') && (key === null || p.permissions.includes(key))
}
export async function dataRequest(plugin, { profileID, directory, api }, method, args = []) {
  const result = await window.desktop.plugin({
    action: 'data',
    route: api?.route,
    id: profileID,
    directory,
    digest: plugin.digest,
    method,
    args,
  })
  if (result?.error) throw Error(result.error)
  return method === 'files.save' ? result : result.value
}
function text(value, limit) {
  if (typeof value !== 'string' || value.length > limit) throw Error('插件文本无效或过长')
  return value
}
export function surface(plugin, data) {
  const { title, text: body, view = 'dialog', actions = [] } = data || {}
  if (
    !['dialog', 'page', 'panel', 'sidebar'].includes(view) ||
    !Array.isArray(actions) ||
    actions.length > 8
  )
    throw Error('插件视图无效')
  return {
    title: text(title, 100),
    text: text(body, 512000),
    view,
    actions: actions.map((item) => {
      const command = plugin.commands.find((c) => c.id === item?.command)
      if (!command) throw Error('插件未声明此命令')
      return { title: text(item.title, 80), command: command.id }
    }),
  }
}
async function reply(plugin, host, [id, mode]) {
  const { d, directory, attempts } = host
  const item = pending(d).find((p) => p.id === id)
  if (!d.live || !item || !['once', 'reject'].includes(mode))
    throw Error('审批请求已变化或回复无效')
  const key = lock.keyOf(directory, item)
  const previous = attempts.get(key)
  if (previous?.posting || previous?.done) throw Error('审批请求已处理')
  const session = d.session.find((s) => s.id === item.sessionID)
  const details = [
    session?.title || item.sessionID,
    item.permission,
    item.metadata?.command,
    ...(item.patterns || []),
  ]
    .filter(Boolean)
    .join('\n')
  if (
    !window.confirm(
      '插件「' +
        plugin.name +
        '」请求' +
        (mode === 'once' ? '允许一次' : '拒绝') +
        '\n\n' +
        details,
    )
  )
    return false
  if (!pending(d).includes(item)) throw Error('审批请求已处理')
  return replyPermission(host, item, mode)
}

// Both the RPC method and its arguments are controlled by untrusted code.
export function request(plugin, host, method, args, consume) {
  if (!Array.isArray(args) || args.length > 2) throw Error('插件参数无效')
  const { d, current, directory, preview, draft, composer } = host
  const requirePermission = (key) => {
    if (!plugin.permissions.includes(key)) throw Error('插件未获得权限 ' + key)
  }
  switch (method) {
    case 'host.current':
    case 'host.authorize':
    case 'host.readText':
    case 'host.stat':
    case 'host.exec':
    case 'host.fetch':
      validateHostRequest(plugin, method, args)
      if (method === 'host.authorize') consume()
      return host.queryHost(method, args)
    case 'projects.current':
      requirePermission('project.read')
      return { directory }
    case 'sessions.current':
      requirePermission('session.read')
      return sessionInfo(current)
    case 'sessions.list':
      requirePermission('session.read')
      return d.session.map(sessionInfo)
    case 'messages.list': {
      requirePermission('message.read')
      const id = args[0] ?? current?.id
      if (!id || !d.session.some((s) => s.id === id)) return []
      return (d.message[id] || []).map((m) => messageInfo(d, m))
    }
    case 'composer.get':
      requirePermission('composer.read')
      if (!draft) throw Error('当前没有可用的 OpenCode 草稿')
      return draft.text
    case 'composer.insert':
      requirePermission('composer.write')
      consume()
      if (!draft || !composer) throw Error('当前没有可用的 OpenCode 草稿')
      if (draft.sending || draft.stopping || !composer.current.insertText)
        throw Error('当前无法插入草稿')
      return composer.current.insertText(text(args[0], 64000))
    case 'settings.get':
      if (!plugin.settings.some((s) => s.key === args[0])) throw Error('插件未声明此设置')
      return dataRequest(plugin, host, method, args)
    case 'storage.get':
    case 'storage.set':
      requirePermission('storage')
      return dataRequest(plugin, host, method, args)
    case 'files.save':
      requirePermission('file.save')
      consume()
      return dataRequest(plugin, host, method, args)
    case 'files.read': {
      requirePermission('file.read')
      const path = text(args[0], 4096)
      if (
        !path ||
        path.startsWith('/') ||
        path.split('/').includes('..') ||
        path !== preview.current?.path
      )
        throw Error('只能读取当前项目已预览的文本文件')
      return preview.current.content
    }
    case 'theme.current':
      requirePermission('theme')
      return document.documentElement.dataset.theme
    case 'notifications.send':
      requirePermission('notification.send')
      return host.notify(plugin, {
        title: text(args[0]?.title, 100),
        body: text(args[0]?.body ?? '', 500),
      })
    case 'permissions.list':
      requirePermission('permission.read')
      return pending(d).map(permissionInfo)
    case 'permissions.reply':
      requirePermission('permission.read')
      requirePermission('permission.reply')
      consume()
      return reply(plugin, host, args)
    case 'ui.show':
      return host.show(plugin, surface(plugin, args[0]))
    case 'status.create':
    case 'status.update':
    case 'status.dispose':
      return host.status(method, args)
    default:
      throw Error('未知的插件操作')
  }
}
