'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { Script } = require('node:vm')
const { validateManifest, validID, permissions } = require('./plugin-manifest.cjs')
const { sameLogin } = require('./store.cjs')

const maxBytes = 2 * 1024 * 1024
const maxPins = 3
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const filename = (bytes) => sha256(bytes) + '.chamber-plugin'

function parse(bytes) {
  try {
    return JSON.parse(bytes)
  } catch {
    throw Error('无法识别插件文件')
  }
}

function verifyPackage(bytes) {
  if (!(bytes instanceof Uint8Array)) throw Error('插件文件无效')
  if (bytes.byteLength > maxBytes) throw Error('插件文件过大，最多 2 MB')
  const payload = parse(Buffer.from(bytes))?.payload
  if (typeof payload !== 'string') throw Error('无法识别插件文件')
  const manifest = parse(payload)
  const info = validateManifest(manifest)
  const { script, css = '', serverScript } = manifest
  if (
    info.server
      ? typeof serverScript !== 'string' || !serverScript.trim()
      : serverScript !== undefined
  )
    throw Error('服务端插件脚本与清单不符')
  if (
    typeof script !== 'string' ||
    !script.trim() ||
    typeof css !== 'string' ||
    (info.runtime === 'worker' && css)
  )
    throw Error('插件脚本或样式无效')
  if (info.runtime === 'worker') {
    // Compile for diagnostics only; a broken development reload retains the old package.
    try {
      new Script('"use strict";\n' + script, { filename: 'index.js', lineOffset: -1 })
    } catch {
      throw Error('插件脚本语法无效，请检查 index.js')
    }
    if (info.server) {
      try {
        new Script('"use strict";\n' + serverScript, { filename: 'server.js', lineOffset: -1 })
      } catch {
        throw Error('服务端插件脚本语法无效，请检查 server.js')
      }
    }
  }
  return { info: { ...info, digest: sha256(payload) }, script, css, serverScript }
}

function read(source) {
  const stat = fs.lstatSync(source)
  if (!stat.isFile() || stat.size > maxBytes) throw Error('请选择有效的插件文件（最多 2 MB）')
  return fs.readFileSync(source)
}

function developerPackage(directory) {
  const manifest = parse(read(path.join(directory, 'manifest.json')))
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    'script' in manifest ||
    'serverScript' in manifest ||
    'css' in manifest
  )
    throw Error('请使用独立的插件清单和 index.js 文件')
  const script = read(path.join(directory, 'index.js')).toString('utf8')
  const serverScript =
    manifest.server === undefined
      ? undefined
      : read(path.join(directory, 'server.js')).toString('utf8')
  const payload = JSON.stringify({ ...manifest, script, serverScript })
  return Buffer.from(JSON.stringify({ payload }))
}

function atomicWrite(file, bytes) {
  const tmp = file + '.' + randomUUID()
  try {
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

function toolbar(info) {
  if (info.runtime === 'native') return [{ id: 'controls', pinned: true }]
  return info.commands.filter((command) => command.menu.includes('composer.toolbar'))
}

function hasHostResources({ host }) {
  return host && (host.files.length || host.commands.length || host.requests.length)
}

function confirmation(info, { old, directory, enable = false, trustedHost = false }) {
  const risk =
    info.runtime === 'native'
      ? '原生插件拥有与客户端界面相同的权限，可读取项目和会话，也能代你批准请求。'
      : '申请权限：' + (info.permissions.map((p) => permissions[p]).join('、') || '无')
  const action = enable ? '启用' : old ? '替换' : '安装'
  return {
    type: info.runtime === 'native' || info.server ? 'warning' : 'question',
    message: action + (enable ? '预装插件' : '') + '「' + info.name + '」' + info.version + '？',
    detail: [
      info.id,
      directory && '开发目录：' + directory,
      enable && info.runtime === 'native' && info.description,
      risk,
      info.host && '插件可获知当前主机和 SSH 用户名。',
      hasHostResources(info) &&
        (trustedHost
          ? '启用后可在所有 SSH 连接上访问声明的主机资源，无需单独授权。'
          : '首次访问远端资源时将另行确认。可在插件管理中撤销授权。'),
      '请只安装你信任的插件。',
      info.server && '含服务端脚本。部署到远端项目时将单独确认。停用或移除本地包不会卸载远端脚本。',
      old && '将替换已安装的「' + old.info.name + '」' + old.info.version,
    ]
      .filter(Boolean)
      .join('\n'),
    buttons: ['取消', action],
    defaultId: 0,
    cancelId: 0,
  }
}

function isNewerVersion(version, installed) {
  const a = version.split('.').map(Number)
  const b = installed.split('.').map(Number)
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0
}

// Never persist a connection profile wholesale. It also contains user settings
// and launcher details that are not part of an SSH login.
function hostGrant(value) {
  // An older project-only grant must never become host-wide during restore.
  if (value?.directory != null) return
  const { key, host, user, sshPort } = value ?? {}
  if (
    typeof key !== 'string' ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(key) ||
    typeof host !== 'string' ||
    !host ||
    host.length > 255 ||
    typeof user !== 'string' ||
    user.length > 255 ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(host + user) ||
    !(sshPort === null || (Number.isInteger(sshPort) && sshPort > 0 && sshPort <= 65535))
  )
    return
  return { key, host, user, sshPort }
}

function restoreGrants(rows) {
  const seen = new Set()
  const grants = []
  for (const row of rows) {
    const grant = hostGrant(row)
    if (!grant) continue
    const login = JSON.stringify([grant.host, grant.user, grant.sshPort])
    if (seen.has(login) || seen.has(grant.key)) continue
    seen.add(login)
    seen.add(grant.key)
    grants.push(grant)
  }
  return grants
}

function withGrants(entry, grants) {
  const record = { ...entry.record }
  if (grants.length) record.hostAccess = { digest: entry.info.digest, grants }
  else delete record.hostAccess
  return { ...entry, record }
}

// Package bytes are immutable, separately hashed (including the envelope).
// Only the index is replaced on activation. An interrupted write cannot
// activate a partial package or authorize a dropped file on next startup.
function createPlugins(dir, bundledPackages = []) {
  const home = path.join(dir, 'plugins')
  const index = path.join(home, 'index.json')
  const legacy = path.join(dir, 'permission.chamber-plugin')
  let entries = new Map()
  let removed = new Set()
  let busy = false
  let damagedIndex = false
  // A persisted bundled flag alone cannot authorize host operations. Verify
  // the package (including its envelope) against the current build each run.
  const bundledFiles = new Set()
  const trustedHost = (record) => !!record.bundled && bundledFiles.has(record.file)

  function status() {
    return Array.from(entries.values(), ({ info, record }) => ({
      ...info,
      enabled: !!record.enabled && !info.problem,
      developer: !!record.directory,
      bundled: !!record.bundled,
      ...(info.host && {
        trustedHost: trustedHost(record),
        hostGrants: record.hostAccess?.grants.map((grant) => ({ ...grant })) ?? [],
      }),
      pins: info.problem ? [] : record.pins,
    }))
  }

  function save(updated, skipped = removed) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 })
    // Keep opt-outs in the same atomic write. Older clients ignore rows without an id.
    const rows = Array.from(updated.values(), (entry) => entry.record)
    for (const id of skipped) rows.push({ removed: id })
    const content = JSON.stringify(rows)
    if (Buffer.byteLength(content) > maxBytes) throw Error('插件目录索引过大')
    if (damagedIndex) fs.copyFileSync(index, index + '.' + randomUUID() + '.bak')
    atomicWrite(index, content)
    entries = updated
    removed = skipped
    damagedIndex = false
  }

  function commit(id, next) {
    const old = entries.get(id)
    const updated = new Map(entries)
    const skipped = new Set(removed)
    if (next) {
      updated.set(id, next)
      skipped.delete(id)
    } else {
      updated.delete(id)
      if (!damagedIndex) skipped.add(id)
    }
    save(updated, skipped)
    // Cleanup happens after commit. If interrupted, unused files are inert.
    if (
      old?.record.file &&
      !Array.from(entries.values()).some((entry) => entry.record.file === old.record.file)
    ) {
      try {
        fs.unlinkSync(path.join(home, old.record.file))
      } catch {}
    }
  }

  function grantHost(digest, profile) {
    const entry = Array.from(entries.values()).find((entry) => entry.info.digest === digest)
    if (
      !entry?.record.enabled ||
      entry.info.problem ||
      entry.info.runtime !== 'worker' ||
      !hasHostResources(entry.info) ||
      trustedHost(entry.record)
    )
      throw Error('插件已变化，请重新授权')
    const { host, user = '' } = profile
    const sshPort =
      profile.sshPort == null || profile.sshPort === '' ? null : Number(profile.sshPort)
    const next = hostGrant({ key: randomUUID(), host, user, sshPort })
    if (!next) throw Error('主机授权范围无效')
    const grants = entry.record.hostAccess?.grants ?? []
    const existing = grants.find((grant) => sameLogin(grant, next))
    if (existing) return { ...existing }
    commit(entry.info.id, withGrants(entry, [...grants, next]))
    return { ...next }
  }

  function forgetHost(profile) {
    const updated = new Map()
    for (const [id, entry] of entries) {
      const grants = entry.record.hostAccess?.grants
      if (!grants) continue
      const keep = grants.filter((grant) => !sameLogin(grant, profile))
      if (keep.length !== grants.length) updated.set(id, withGrants(entry, keep))
    }
    if (updated.size) save(new Map([...entries, ...updated]))
    return updated.size > 0
  }

  function install(bytes, pkg, { directory, bundled = false }) {
    const { info } = pkg
    const old = entries.get(info.id)
    const choices = toolbar(info)
    const remaining =
      maxPins - status().reduce((n, row) => n + (row.id === info.id ? 0 : row.pins.length), 0)
    const pins = (
      old
        ? old.record.pins.filter((id) => choices.some((c) => c.id === id))
        : choices.filter((c) => c.pinned).map((c) => c.id)
    ).slice(0, Math.max(0, remaining))
    const record = {
      id: info.id,
      file: filename(bytes),
      directory,
      enabled: old?.record.enabled ?? true,
      pins,
    }
    if (bundled) {
      record.bundled = true
      // The native bridge has full renderer access regardless of declared permissions.
      if (
        info.runtime === 'native' ||
        old?.record.needsConsent ||
        info.permissions.some((p) => !old?.info.permissions.includes(p))
      ) {
        record.needsConsent = true
        record.enabled = false
      }
    } else if (
      old?.record.hostAccess &&
      !old.record.bundled &&
      old.record.directory === directory &&
      old.info.digest === info.digest
    ) {
      // Repacking identical code and declarations can change just the envelope.
      record.hostAccess = old.record.hostAccess
    }
    fs.mkdirSync(home, { recursive: true, mode: 0o700 })
    atomicWrite(path.join(home, record.file), bytes)
    commit(info.id, { ...pkg, record })
  }

  function broken(record, problem = '已安装的插件校验失败，已停止加载。请重新安装或卸载。') {
    const info = {
      id: record.id,
      name: record.id,
      version: '',
      digest: '',
      runtime: 'worker',
      permissions: [],
      commands: [],
      settings: [],
      problem,
    }
    entries.set(record.id, { info, record })
  }

  function restore() {
    if (!fs.existsSync(index)) {
      if (!fs.existsSync(legacy)) return
      // The old single-file location has no record of installation consent.
      broken(
        { id: 'permission-review', pins: ['controls'], enabled: true },
        '发现旧目录中的快速批准插件，请通过「从文件安装」确认安装。',
      )
      return
    }
    let rows
    try {
      rows = parse(read(index))
      if (!Array.isArray(rows)) throw Error('插件列表无效')
    } catch {
      // Leave unreadable data untouched until the user explicitly repairs it.
      damagedIndex = true
      broken({ id: 'registry', pins: [], enabled: false })
      return
    }
    let remaining = maxPins
    for (const row of rows) {
      if (validID(row?.removed)) {
        removed.add(row.removed)
        continue
      }
      if (!validID(row?.id) || entries.has(row.id)) continue
      const record = {
        id: row.id,
        enabled: row.enabled === true,
        pins: Array.isArray(row.pins) ? row.pins.filter(validID) : [],
        file:
          typeof row.file === 'string' && /^[0-9a-f]{64}\.chamber-plugin$/.test(row.file)
            ? row.file
            : undefined,
        directory:
          typeof row.directory === 'string' && path.isAbsolute(row.directory)
            ? row.directory
            : undefined,
      }
      if (row.bundled === true && !record.directory) {
        record.bundled = true
        if (row.needsConsent === true) {
          record.needsConsent = true
          record.enabled = false
        }
      }
      try {
        if (!record.file) throw Error('插件文件缺失')
        const bytes = read(path.join(home, record.file))
        if (filename(bytes) !== record.file) throw Error('插件文件已改变')
        const pkg = verifyPackage(bytes)
        if (pkg.info.id !== record.id || (record.directory && pkg.info.runtime !== 'worker'))
          throw Error('插件信息不匹配')
        const access = row.hostAccess
        if (
          hasHostResources(pkg.info) &&
          !record.needsConsent &&
          access?.digest === pkg.info.digest &&
          Array.isArray(access.grants)
        ) {
          const grants = restoreGrants(access.grants)
          if (grants.length) record.hostAccess = { digest: pkg.info.digest, grants }
        }
        const choices = toolbar(pkg.info)
        record.pins = [...new Set(record.pins)]
          .filter((id) => choices.some((c) => c.id === id))
          .slice(0, remaining)
        remaining -= record.pins.length
        entries.set(record.id, { ...pkg, record })
      } catch {
        broken(record)
      }
    }
  }

  // Only the build manifest supplies defaults. Never scan user files for plugins.
  function preinstall() {
    if (damagedIndex || !Array.isArray(bundledPackages)) return
    for (const source of bundledPackages) {
      try {
        const bytes = Buffer.from(source, 'utf8')
        const pkg = verifyPackage(bytes)
        const { info } = pkg
        if (info.host) bundledFiles.add(filename(bytes))
        const old = entries.get(info.id)
        if (removed.has(info.id)) continue
        if (old) {
          if (!old.record.bundled || old.info.problem) continue
          if (!isNewerVersion(info.version, old.info.version)) continue
          // Both approval variants occupy the same native slot.
          if (info.runtime === 'native' && info.name !== old.info.name) continue
        }
        install(bytes, pkg, { bundled: true })
      } catch (error) {
        // A bad package or a read-only profile must not prevent the app from starting.
        console.warn('无法预装插件', error.message)
      }
    }
  }
  restore()
  preinstall()

  async function choose(data, dialog, win, old) {
    const reload = data.action === 'reload'
    const dev = data.action === 'developer' || reload
    let directory, bytes
    if (reload) {
      if (!old?.record.directory) throw Error('请先选择开发目录')
      directory = old.record.directory
    } else if (!dev && data.bytes !== undefined) {
      if (!(data.bytes instanceof Uint8Array) || data.bytes.byteLength > maxBytes)
        throw Error('请选择有效的插件文件（最多 2 MB）')
      bytes = Buffer.from(data.bytes)
    } else {
      const choice = await dialog.showOpenDialog(
        win,
        dev
          ? {
              title: '加载开发插件',
              properties: ['openDirectory'],
            }
          : {
              title: '安装本地插件',
              properties: ['openFile'],
              filters: [{ name: 'Align 插件', extensions: ['chamber-plugin'] }],
            },
      )
      if (choice.canceled) return
      if (dev) directory = fs.realpathSync(choice.filePaths[0])
      else bytes = read(choice.filePaths[0])
    }
    if (directory) bytes = developerPackage(directory)
    const pkg = verifyPackage(bytes)
    const { info } = pkg
    if (directory && info.runtime !== 'worker') throw Error('原生插件请先打包，再从文件安装')
    if (data.id != null && data.id !== info.id) throw Error('所选文件的插件标识与当前插件不一致')
    old = entries.get(info.id)
    if (
      old?.record.file === filename(bytes) &&
      !old.record.bundled &&
      old.record.directory === directory &&
      !old.info.problem
    )
      return
    if (
      !reload ||
      old.info.problem ||
      !!info.server !== !!old.info.server ||
      info.permissions.some((p) => !old.info.permissions.includes(p))
    ) {
      const result = await dialog.showMessageBox(win, confirmation(info, { old, directory }))
      if (result.response !== 1) return
    }
    install(bytes, pkg, { directory })
  }

  async function manage(data, dialog, win) {
    if (data.action === 'status') return status()
    if (busy) throw Error('正在处理插件，请稍后重试')
    busy = true
    try {
      const old = entries.get(data.id)
      if (['install', 'developer', 'reload'].includes(data.action)) {
        await choose(data, dialog, win, old)
      } else {
        if (!old) throw Error('找不到已安装的插件')
        if (data.action === 'remove') {
          commit(data.id, null)
          if (data.id === 'permission-review') fs.rmSync(legacy, { force: true })
        } else {
          if (old.info.problem) throw Error('请先重新安装插件')
          const record = { ...old.record }
          if (data.action === 'revoke-host') {
            const grants = record.hostAccess?.grants
            if (data.digest !== old.info.digest || !grants?.some((grant) => grant.key === data.key))
              throw Error('主机授权已变化，请重试')
            commit(
              data.id,
              withGrants(
                old,
                grants.filter((grant) => grant.key !== data.key),
              ),
            )
            return status()
          } else if (data.action === 'enable' && typeof data.enabled === 'boolean') {
            if (data.enabled && record.needsConsent) {
              const result = await dialog.showMessageBox(
                win,
                confirmation(old.info, { enable: true, trustedHost: trustedHost(record) }),
              )
              if (result.response !== 1) return status()
              delete record.needsConsent
            }
            record.enabled = data.enabled
          } else if (data.action === 'pin' && typeof data.pinned === 'boolean') {
            if (!toolbar(old.info).some((c) => c.id === data.command))
              throw Error('该命令不能固定到工具栏')
            record.pins = record.pins.filter((id) => id !== data.command)
            if (data.pinned) {
              if (
                !old.record.pins.includes(data.command) &&
                status().flatMap((row) => row.pins).length >= maxPins
              )
                throw Error('工具栏最多固定 3 个插件操作，请先取消其他固定项')
              record.pins.push(data.command)
            }
          } else throw Error('无效的插件操作')
          commit(data.id, { ...old, record })
        }
      }
      return status()
    } finally {
      busy = false
    }
  }

  return {
    status,
    manage,
    grantHost,
    forgetHost,
    // Only the main process can read deployment code. Never send it to the Worker.
    serverPackage(digest) {
      for (const entry of entries.values()) {
        if (entry.info.server && entry.info.digest === digest) return entry
      }
    },
    asset(url) {
      for (const { info, record, script, css } of entries.values()) {
        if (info.runtime !== 'native' || !record.enabled) continue
        const base = '/plugin/' + info.digest
        if (url === base + '.js') return script
        if (url === base + '.css') return css
      }
    },
    worker(digest) {
      for (const { info, record, script } of entries.values()) {
        if (info.runtime === 'worker' && record.enabled && info.digest === digest) return script
      }
    },
  }
}
module.exports = { createPlugins, verifyPackage }
