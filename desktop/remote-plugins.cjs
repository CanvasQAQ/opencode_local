'use strict'
const { createHash } = require('node:crypto')
const { prefix, commandName, metadata, settingsFor } = require('./remote-metadata.cjs')

const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const revision = (digest) => digest.slice(0, 16)
const filename = (id, digest) => 'chamber-' + id + '@' + revision(digest) + '.js'

// All code comes from the locally verified package. Settings stay in the first
// line as JSON data, never interpolated into executable expressions.
function deployment({ info, serverScript }, values) {
  const { id, version, digest, server } = info
  const settings = settingsFor(server, values)
  const header =
    prefix + JSON.stringify({ id, version, digest, settings, imageLimitKey: server.imageLimitKey })
  if (Buffer.byteLength(header) > 32768) throw Error('模型规则过多，请减少后重试')
  // Some 1.x builds retain imported modules across /instance/dispose. Reread
  // settings on activation and use a different filename on a package upgrade.
  const source =
    header +
    `
export default async function chamberPlugin(input) {
  const { readFile } = await import('node:fs/promises')
  const { fileURLToPath } = await import('node:url')
  const { resolve } = await import('node:path')
  const file = new URL(import.meta.url)
  if (fileURLToPath(file) !== resolve(input.directory, '.opencode/plugins/${filename(id, digest)}')) return {}
  const source = await readFile(file, 'utf8')
  const header = source.split('\\n', 1)[0]
  if (!header.startsWith('${prefix}')) throw Error('Invalid plugin metadata')
  const meta = JSON.parse(header.slice(${prefix.length}))
  if (meta.digest !== '${digest}') throw Error('Plugin version changed')
  const hooks = await activateServer(input, meta.settings)
  return {
    ...hooks,
    async config(config) {
      await hooks.config?.(config)
      config.command ??= {}
      config.command['${commandName(id)}'] = { description: header, template: 'Show plugin status' }
    }
  }
}

${serverScript}
`
  if (Buffer.byteLength(source) > 2 * 1024 * 1024) throw Error('生成的服务端插件超过 2 MB')
  return { header, source, hash: sha256(source) }
}

function identify(pkg, file, receipt) {
  const { info } = pkg
  const { hash, writable, header } = file
  const empty = info.server.settings.map(({ key }) => [key, {}])
  const result = {
    hash,
    writable,
    conflict: !!hash,
    loaded: false,
    current: false,
    version: null,
    settings: Object.fromEntries(empty),
  }
  const meta = metadata(header)
  if (!hash || meta?.id !== info.id) return result
  try {
    const current =
      !!pkg.serverScript &&
      meta.digest === info.digest &&
      deployment(pkg, meta.settings).hash === hash
    if (!current && receipt?.hash !== hash) return result
    result.conflict = false
    result.current = current
    result.version = meta.version
    result.settings = settingsFor(info.server, meta.settings)
  } catch {}
  return result
}

function confirmation(info, profile, directory, operation, before, version, previous) {
  const installing = operation === 'install'
  const verb = installing
    ? before.hash
      ? '更新'
      : '安装'
    : operation === 'remove'
      ? '卸载'
      : '重新加载'
  return {
    type: 'warning',
    message: verb + '服务端插件「' + info.name + '」？',
    detail: [
      (profile.user ? profile.user + '@' : '') + profile.host + ' · OpenCode ' + version,
      directory +
        '/.opencode/plugins/' +
        filename(
          info.id,
          installing ? info.digest : metadata(previous.header)?.digest || info.digest,
        ),
      installing &&
        '版本 ' + info.version + (info.signed ? ' · 已验证签名' : ' · 未签名，请核实来源'),
      installing && '脚本以远端服务账号的权限运行，可访问会话、文件和网络。规则会写入项目目录。',
      '将重新加载当前项目实例。其他连接到此项目的客户端也会受到影响。',
    ]
      .filter(Boolean)
      .join('\n'),
    buttons: ['取消', verb],
    defaultId: 0,
    cancelId: 0,
  }
}

async function idle(request) {
  const [status, terminals] = await Promise.all([request('/session/status'), request('/pty')])
  if (!status || typeof status !== 'object' || Array.isArray(status) || !Array.isArray(terminals))
    throw Error('无法确认项目是否空闲，请重新检测')
  if (Object.values(status).some((s) => s?.type !== 'idle'))
    throw Error('项目中有会话正在执行任务，请结束后再操作')
  if (terminals.some((p) => p?.status !== 'exited'))
    throw Error('重新加载会关闭终端，请先结束当前项目的终端')
}

async function inspect(pkg, file, receipt, request) {
  const result = identify(pkg, file, receipt)
  if (result.conflict) {
    result.warning = '同名文件未受管理或内容已改变。为保护已有文件，无法覆盖或删除。'
    return result
  }
  try {
    const commands = await request('/command')
    const active = commands.find((c) => c.name === commandName(pkg.info.id))
    result.loaded = !!active && (!file.hash || active.description === file.header)
    if (file.hash && !result.loaded)
      result.warning = '文件已安装，尚未确认当前版本已加载。请重新加载或检查服务端插件日志。'
    if (!file.hash && result.loaded) result.warning = '文件已移除，项目仍在使用旧版本，请重新加载。'
  } catch {
    result.warning = '无法确认运行状态，请检查服务端连接后重新检测。'
  }
  return result
}

function remoteManager({ ssh, store, plugins, confirm }) {
  let busy = false
  return async function manage(data, { profile, version, gateway, valid }) {
    const { directory, operation, expected, digest } = data
    if (!valid() || directory === '/') throw Error('请先打开有效的项目目录')
    // Keep only host-owned deployment receipts, never executable code. A user
    // can still remove a managed file after deleting the local package.
    const receipts = (value) =>
      store.settings('remote:deployments', { id: profile.id, directory, value }).value ?? {}
    const records = receipts()
    if (operation === 'list') return Object.values(records).map((r) => r.info)
    if (busy) throw Error('正在处理远端插件，请稍后重试')
    const local = plugins.serverPackage(digest)
    const pkg = local || Object.values(records).find((r) => r.info.digest === digest)
    if (
      !pkg ||
      !['check', 'install', 'remove', 'reload'].includes(operation) ||
      (!local && operation === 'install')
    )
      throw Error('服务端插件或项目无效，请重新检测')
    const { info } = pkg
    const guard = () => {
      if (!valid() || plugins.serverPackage(digest) !== local)
        throw Error('连接、项目或插件已变化，请重新检测')
    }
    const request = (path) => {
      guard()
      return gateway.pluginRequest(directory, path)
    }
    const file = (action, source) => {
      guard()
      return ssh.pluginFile({
        directory,
        id: info.id,
        action,
        expected,
        source,
        revision: revision(info.digest),
      })
    }
    busy = true
    try {
      guard()
      const path = await request('/path')
      if (path?.directory !== directory) throw Error('服务端项目路径不一致，请重新打开项目')
      const previous = await file('check')
      guard()
      const saved = records[info.id]
      if (operation === 'check') {
        const status = await inspect(pkg, previous, saved, request)
        guard()
        return status
      }
      const before = identify(pkg, previous, saved)
      if (
        before.conflict ||
        expected !== previous.hash ||
        (operation === 'remove' && !previous.hash)
      )
        throw Error('远端插件已变化或存在同名文件，请重新检测')
      if (operation !== 'reload' && !previous.writable)
        throw Error('远端目录不可写，请检查 SSH 用户权限')
      const next = operation === 'install' ? deployment(pkg, data.settings) : null
      if (
        !(await confirm(
          confirmation(info, profile, directory, operation, before, version, previous),
        ))
      )
        return { canceled: true }
      await idle(request)
      guard()
      const after =
        operation === 'reload' ? await file('check') : await file(operation, next?.source)
      guard()
      if (operation === 'reload' && after.hash !== expected)
        throw Error('远端插件已变化，请重新检测')
      const { id, name, server } = info
      const record = { hash: after.hash, info: { id, name, version: info.version, digest, server } }
      if (operation === 'install') receipts({ ...records, [id]: record })
      try {
        // A session may have started while SSH was uploading the file.
        await idle(request)
        if ((await request('/instance/dispose')) !== true) throw Error()
      } catch {
        guard()
        if (operation === 'reload') throw Error('重新加载失败，请检查服务状态后重试')
        const result = await inspect(pkg, after, record, request)
        result.warning =
          '文件已' + (after.hash ? '写入' : '移除') + '，项目未重新加载。请在空闲时重新加载。'
        return result
      }
      const result = await inspect(pkg, after, record, request)
      guard()
      // Keep the removal handle while stale hooks are still active.
      if (!after.hash && !result.loaded && !result.warning && saved) {
        const remaining = { ...records }
        delete remaining[id]
        receipts(remaining)
      }
      return result
    } finally {
      busy = false
    }
  }
}

module.exports = { deployment, remoteManager, idle }
