'use strict'
const { validID } = require('./plugin-manifest.cjs')

// The same single-line record identifies the file and the successfully initialized
// hooks. Do not accept arbitrary settings from remote command descriptions.
const prefix = '// chamber-server-v1 '
const commandName = (id) => 'chamber-managed-' + id

function settingsFor(server, value = {}) {
  const field = server.settings[0]
  const rules = field && value?.[field.key]
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
  if (!object(value) || Object.keys(value).some((k) => k !== field?.key))
    throw Error('服务端插件设置无效')
  if (!field) return {}
  if (!object(rules)) throw Error('模型规则无效')
  for (const [model, limit] of Object.entries(rules)) {
    if (
      model.length > 512 ||
      !model.isWellFormed() ||
      !/^[^/]+\/.+$/.test(model) ||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(model) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 9999
    )
      throw Error('请为每个模型填写 1 到 9999 之间的整数')
  }
  return { [field.key]: rules }
}

function metadata(header) {
  if (typeof header !== 'string' || !header.startsWith(prefix) || header.length > 32768) return
  try {
    const meta = JSON.parse(header.slice(prefix.length))
    if (
      validID(meta?.id) &&
      typeof meta.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(meta.digest) &&
      typeof meta.version === 'string' &&
      /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(meta.version)
    )
      return meta
  } catch {}
}

function projectCommands(commands) {
  const visible = []
  const imageLimits = new Map()
  for (const command of commands) {
    const meta = metadata(command.description)
    if (!meta || command.name !== commandName(meta.id)) {
      visible.push(command)
      continue
    }
    if (!validID(meta.imageLimitKey)) continue
    const key = meta.imageLimitKey
    try {
      const settings = settingsFor({ settings: [{ key }] }, meta.settings)
      for (const [model, n] of Object.entries(settings[key]))
        imageLimits.set(model, Math.min(n, imageLimits.get(model) ?? Infinity))
    } catch {}
  }
  return { visible, imageLimits }
}

// Project config is a merged runtime view. Do not persist the transient hook
// registration or its auto-discovered file when editing unrelated settings.
function editableProjectConfig(config, directory) {
  if (!config?.command) return config
  const command = { ...config.command }
  const files = new Set()
  for (const [name, entry] of Object.entries(command)) {
    const meta = metadata(entry?.description)
    if (!meta || name !== commandName(meta.id)) continue
    delete command[name]
    files.add(
      directory + '/.opencode/plugins/chamber-' + meta.id + '@' + meta.digest.slice(0, 16) + '.js',
    )
  }
  if (!files.size) return config
  const next = { ...config, command }
  if (Array.isArray(next.plugin)) {
    next.plugin = next.plugin.filter((spec) => {
      if (typeof spec !== 'string' || !spec.startsWith('file:///')) return true
      try {
        return !files.has(decodeURIComponent(new URL(spec).pathname))
      } catch {
        return true
      }
    })
  }
  delete next.plugin_origins
  return next
}

module.exports = {
  prefix,
  commandName,
  settingsFor,
  metadata,
  projectCommands,
  editableProjectConfig,
}
