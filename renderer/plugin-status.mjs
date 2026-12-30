import { validID } from '../desktop/plugin-manifest.cjs'

const colors = ['default', 'muted', 'accent', 'success', 'warning', 'danger']
const mutable = ['title', 'icon', 'tooltip', 'onClick']

function check(ok, message = '插件状态项格式无效') {
  if (!ok) throw Error(message)
}

// Only return host-owned fields, even for hand-written Worker messages.
function record(input, output) {
  check(input && Object.getPrototypeOf(input) === Object.prototype)
  check(Object.keys(input).every((key) => Object.hasOwn(output, key)))
  for (const key of Object.keys(output)) if (output[key] === undefined) delete output[key]
  return output
}

function text(value, limit = 80, multiline = false) {
  check(typeof value === 'string' && value.length <= limit && value.trim(), '状态项文本无效或过长')
  const normalized = value.replace(/\r\n/g, '\n')
  const single = multiline ? normalized.replaceAll('\n', '') : normalized
  check(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(single), '状态项文本包含无效字符')
  return normalized.trim()
}

function list(input, min, max, parse) {
  check(Array.isArray(input) && input.length >= min && input.length <= max)
  return Array.from(input, parse)
}

function number(value, min = 0, max = 24) {
  check(Number.isFinite(value) && value >= min && value <= max)
  return value
}

function size(value, max = 24) {
  check(number(value, 0, max) > 0)
  return value
}

function progress({ value, max }) {
  return { max: size(max, 1e12), value: number(value, 0, max) }
}

function values(input) {
  return list(input, 1, 64, (n) => number(n, -1e12, 1e12))
}

function color(value) {
  check(value === undefined || colors.includes(value))
  return value
}

function shape(input) {
  const { type, filled, x1, y1, x2, y2, cx, cy, r, x, y, width, height, points } = input || {}
  check(filled === undefined || typeof filled === 'boolean')
  const base = { type, color: color(input?.color), filled }
  switch (type) {
    case 'line':
      return record(input, {
        ...base,
        x1: number(x1),
        y1: number(y1),
        x2: number(x2),
        y2: number(y2),
      })
    case 'circle':
      return record(input, { ...base, cx: number(cx), cy: number(cy), r: size(r) })
    case 'rect':
      return record(input, {
        ...base,
        x: number(x),
        y: number(y),
        width: size(width),
        height: size(height),
      })
    case 'polyline':
      return record(input, {
        ...base,
        points: list(points, 2, 32, (pair) => list(pair, 2, 2, (n) => number(n))),
      })
    default:
      throw Error('状态项图形无效')
  }
}

function icon(input) {
  const { type, name, badge } = input || {}
  const base = {
    type,
    color: color(input?.color),
    badge: badge === undefined ? undefined : text(badge, 3),
  }
  switch (type) {
    case 'icon':
      check(validID(name), '状态项图标名称无效')
      return record(input, { ...base, name })
    case 'ring':
    case 'bar':
    case 'segments':
      return record(input, { ...base, ...progress(input) })
    case 'sparkline':
    case 'bars':
      return record(input, { ...base, values: values(input.values) })
    case 'text':
      return record(input, { ...base, text: text(input.text, 4) })
    case 'spinner':
      return record(input, base)
    case 'vector':
      return record(input, { ...base, shapes: list(input.shapes, 1, 16, shape) })
    default:
      throw Error('状态项图标无效')
  }
}

function command(plugin, id) {
  check(
    plugin.commands.some((c) => c.id === id),
    '插件未声明此命令',
  )
  return id
}

function content(plugin, blocks, interactive) {
  return list(blocks, 1, 20, (b) => {
    const type = b?.type
    switch (type) {
      case 'text':
        return record(b, { type, text: text(b.text, 1000, true) })
      case 'row':
        return record(b, { type, label: text(b.label), value: text(b.value, 120) })
      case 'progress':
        return record(b, { type, ...progress(b) })
      case 'chart':
        return record(b, { type, values: values(b.values) })
      case 'divider':
        return record(b, { type })
      case 'button':
        check(interactive, '状态项悬浮提示不能包含按钮')
        return record(b, { type, title: text(b.title), command: command(plugin, b.command) })
      default:
        throw Error('状态项内容无效')
    }
  })
}

function tooltip(plugin, value) {
  if (value === undefined) return
  if (typeof value === 'string') return text(value, 1000, true)
  check(
    value && (value.title !== undefined || value.text !== undefined || value.content !== undefined),
  )
  return record(value, {
    title: value.title === undefined ? undefined : text(value.title),
    text: value.text === undefined ? undefined : text(value.text, 1000, true),
    content: value.content === undefined ? undefined : content(plugin, value.content, false),
  })
}

function onClick(plugin, value) {
  if (value === undefined) return
  const type = value?.type
  if (type === 'command') return record(value, { type, command: command(plugin, value.command) })
  check(type === 'popover', '状态项点击操作无效')
  return record(value, {
    type,
    title: value.title === undefined ? undefined : text(value.title),
    content: content(plugin, value.content, true),
  })
}

export function statusRequest(plugin, store, method, args) {
  check(Array.isArray(args) && args.length === (method === 'status.update' ? 2 : 1))
  const [item, patch] = args
  const id = method === 'status.create' ? item?.id : item
  check(validID(id), '状态项标识无效')
  let next
  if (method === 'status.create') {
    check(!store.has(id), '状态项标识重复')
    check(store.size < 8, '每个插件最多创建 8 个状态项')
    next = item
  } else {
    check(store.has(id), '状态项不存在或已移除')
    if (method === 'status.dispose') {
      store.delete(id)
      return
    }
    check(method === 'status.update' && patch && Object.getPrototypeOf(patch) === Object.prototype)
    check(
      Object.keys(patch).every((key) => mutable.includes(key)),
      '状态项更新字段无效',
    )
    next = { ...store.get(id), ...patch }
    if (patch.tooltip === null) delete next.tooltip
    if (patch.onClick === null) delete next.onClick
  }
  check(next.location === 'sidebar.footer', '状态项位置无效')
  store.set(
    id,
    record(next, {
      id,
      location: next.location,
      title: text(next.title),
      icon: icon(next.icon),
      tooltip: tooltip(plugin, next.tooltip),
      onClick: onClick(plugin, next.onClick),
    }),
  )
}
