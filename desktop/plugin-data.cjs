'use strict'
const { saveFile, suggestedName } = require('./download.cjs')
const safeKey = (key) =>
  typeof key === 'string' && /^[\w.-]{1,100}$/.test(key) && !Object.hasOwn(Object.prototype, key)

// Caller checks active plugin digest, connection and project before each operation.
async function pluginData(plugin, data, store, destination, valid) {
  if (plugin.runtime === 'native') {
    if (data.action !== 'settings') throw Error('无效的插件操作')
    return store.settings(plugin.id, data)
  }
  const { method, args } = data
  if (data.action !== 'data' || !Array.isArray(args)) throw Error('无效的插件操作')
  if (method === 'files.save' && plugin.permissions.includes('file.save')) {
    const [name, content] = args
    if (
      typeof name !== 'string' ||
      name.length > 150 ||
      !/\.(txt|md|json|csv)$/i.test(name) ||
      suggestedName(name) !== name ||
      typeof content !== 'string' ||
      Buffer.byteLength(content) > 4 * 1024 * 1024
    )
      throw Error('请选择有效的文本文件名，内容最多 4 MB')
    return saveFile(
      name,
      async (filename) => {
        const result = await destination(filename)
        if (!valid()) throw Error('项目或插件已变化，请重试')
        if (result && !/\.(txt|md|json|csv)$/i.test(result)) throw Error('文件扩展名不受支持')
        return result
      },
      () => [Buffer.from(content)],
    )
  }
  const key = 'worker:' + plugin.id
  const scope = { id: data.id, directory: data.directory }
  const current = store.settings(key, scope).value || {}
  // Older releases used a second slot. Keep it read-only and let current keys win,
  // including explicit null values, without duplicating large storage records.
  const legacy = store.settings('signed:' + plugin.id, scope).value
  const saved = { ...legacy?.settings, ...current.settings }
  const settings = Object.fromEntries(
    plugin.settings.map((field) => [
      field.key,
      typeof saved[field.key] === (field.type === 'boolean' ? 'boolean' : 'string')
        ? saved[field.key]
        : (field.default ?? (field.type === 'boolean' ? false : '')),
    ]),
  )
  let next
  if (method === 'settings.list') return { value: settings }
  if (method === 'settings.save') {
    for (const field of plugin.settings) {
      const v = args[0]?.[field.key]
      if (typeof v !== (field.type === 'boolean' ? 'boolean' : 'string') || v.length > 4096)
        throw Error('插件设置无效')
      settings[field.key] = v
    }
    next = { ...current, settings }
  } else if (method === 'settings.get') {
    if (!Object.hasOwn(settings, args[0])) throw Error('插件未声明此设置')
    return { value: settings[args[0]] }
  } else if (plugin.permissions.includes('storage') && safeKey(args[0])) {
    if (method === 'storage.get') {
      const storage = Object.hasOwn(current.storage || {}, args[0])
        ? current.storage
        : legacy?.storage
      return { value: storage?.[args[0]] }
    }
    if (method === 'storage.set') {
      const json = JSON.stringify(args[1])
      if (json === undefined || json.length > 256000) throw Error('插件数据无效或过大')
      next = { ...current, storage: { ...current.storage, [args[0]]: JSON.parse(json) } }
    }
  }
  if (!next) throw Error('插件操作未授权或参数无效')
  store.settings(key, { ...scope, value: next })
  return { value: true }
}
module.exports = { pluginData }
