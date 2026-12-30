const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { cliEngine } = require('./engines.cjs')
const { validID } = require('./plugin-manifest.cjs')
const { waitOptions, waitSeconds } = require('./connection-timeout.cjs')
const cacheLimits = [0, 64, 256, 512]
const validSidebarWidth = (width) => Number.isSafeInteger(width) && width >= 208 && width <= 520
const validDisplayName = (name) =>
  typeof name === 'string' && name.length <= 64 && !/[\p{Cc}\p{Bidi_Control}]/u.test(name)
function localDisplayName() {
  try {
    const name = os.userInfo().username.trim()
    if (name && validDisplayName(name)) return name
  } catch {}
  return '本地用户'
}
function statusLayout(rows) {
  if (!Array.isArray(rows) || rows.length > 256) return null
  const seen = new Set()
  const layout = []
  for (const row of rows) {
    const { key, hidden } = row ?? {}
    if (typeof key !== 'string' || typeof hidden !== 'boolean' || seen.has(key)) return null
    const ids = key.split('/', 3)
    if (ids.length !== 2 || !ids.every(validID)) return null
    seen.add(key)
    layout.push({ key, hidden })
  }
  return layout
}
const defaults = {
  restore: true,
  requests: true,
  completions: true,
  downloads: true,
  projectsCollapsed: false,
}
const emptyWorkspace = () => ({ projects: [], directory: '', sessionID: '' })
class ProfileError extends Error {}
const sameLogin = (a, b) =>
  a.host === b.host &&
  (a.user || '') === (b.user || '') &&
  Number(a.sshPort || 0) === Number(b.sshPort || 0)
function port(value, label = 'OpenCode 端口') {
  if (value == null || value === '') return undefined
  if (
    !['number', 'string'].includes(typeof value) ||
    !/^\d{1,5}$/.test(value) ||
    +value < 1 ||
    +value > 65535
  )
    throw new ProfileError(label + '应为 1 到 65535 之间的整数')
  return +value
}
const validPath = (p) =>
  typeof p === 'string' &&
  p.startsWith('/') &&
  p.length <= 4096 &&
  !/[\x00-\x1f\x7f]/.test(p) &&
  !p.split('/').includes('..')
function createStore(dir, safe) {
  const file = path.join(dir, 'profiles.json')
  const defaultDisplayName = localDisplayName()
  let db = { profiles: [], theme: 'system' }
  if (fs.existsSync(file)) db = JSON.parse(fs.readFileSync(file, 'utf8'))
  function save() {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 })
    fs.renameSync(file + '.tmp', file)
  }
  // Recover prefixes saved by earlier versions. Keep an unreadable encrypted
  // record until the user replaces it, so a temporary keychain error is reversible.
  let migrated = false
  db.profiles = db.profiles.map((p) => {
    const { username, password, trustConfiguredModels, hasSecret, clearSecrets, ...profile } = p
    if (
      ['username', 'password', 'trustConfiguredModels', 'hasSecret', 'clearSecrets'].some(
        (key) => key in p,
      )
    )
      migrated = true
    if (profile.secret) {
      try {
        const previous = JSON.parse(safe.decryptString(Buffer.from(profile.secret, 'base64')))
        if (!profile.prefix) profile.prefix = String(previous.prefix || '')
        delete profile.secret
        migrated = true
      } catch {}
    }
    return profile
  })
  if (!Array.isArray(db.resumeHosts)) delete db.resumeHosts
  db.preferences = { ...defaults, ...db.preferences }
  db.preferences.displayName = validDisplayName(db.preferences.displayName)
    ? db.preferences.displayName.trim()
    : ''
  db.preferences.statusLayout = statusLayout(db.preferences.statusLayout) ?? []
  db.preferences.connectionTimeout = waitSeconds(db.preferences.connectionTimeout)
  if (!validSidebarWidth(db.preferences.sidebarWidth)) db.preferences.sidebarWidth = null
  function syncProjects() {
    const keys = new Set(
      db.profiles.flatMap((p) => (p.workspace?.projects || []).map((dir) => p.id + '\0' + dir)),
    )
    const saved = db.preferences
    saved.order = [...new Set([...(saved.order || []).filter((key) => keys.has(key)), ...keys])]
    saved.folded = (saved.folded || []).filter((key) => keys.has(key))
  }
  syncProjects()
  // Profiles created before local history have no limit. A saved 0 means off.
  if (db.cacheLimit === undefined) db.cacheLimit = 256
  else if (!cacheLimits.includes(db.cacheLimit)) db.cacheLimit = 0
  if (migrated) save()
  function read() {
    return {
      theme: db.theme,
      preferences: { ...db.preferences, defaultDisplayName },
      lastHost: db.lastHost,
      resumeHosts: db.resumeHosts,
      cacheLimit: db.cacheLimit,
      profiles: db.profiles.map((p) => ({
        id: p.id,
        alias: p.alias || '',
        pending: p.pending || [],
        host: p.host,
        user: p.user,
        sshPort: p.sshPort,
        port: p.port,
        autoPort: p.autoPort,
        auto: p.auto,
        startService: p.startService,
        stopped: p.stopped,
        ...(p.stopPending && { stopPending: true }),
        workspace: p.workspace || emptyWorkspace(),
        prefix: p.prefix || '',
        ...(p.secret ? { prefixUnavailable: true } : {}),
      })),
    }
  }
  function prepare(raw) {
    const existing = db.profiles.find((p) => p.id === raw.id)
    const value = (name, limit = 255) => {
      const s = String(raw[name] ?? '')
      if (s.length > limit || /[\x00-\x1f\x7f]/.test(s)) throw new ProfileError('设置内容不合法')
      return s
    }
    const requested = port(raw.port)
    const autoPort = raw.autoPort === true || requested === undefined
    const login = {
      host: value('host').trim(),
      user: value('user').trim(),
      sshPort: port(raw.sshPort, 'SSH 端口'),
    }
    const same =
      existing && sameLogin(existing, login) && (autoPort || port(existing.port) === requested)
    // An automatically chosen port belongs to this exact SSH account. Do not
    // carry a stale hint across edits or trust a hint supplied by the renderer.
    const account = {
      ...login,
      autoPort,
      port: autoPort ? (same ? port(existing.port) : undefined) : requested,
    }
    const profile = {
      ...account,
      id: same ? existing.id : randomUUID(),
      alias: value('alias', 64).trim(),
      prefix: value('prefix', 512).trim(),
      auto: raw.auto !== false,
      startService: raw.startService !== false,
      workspace: same && existing.workspace ? existing.workspace : emptyWorkspace(),
    }
    const unavailable = existing?.secret && !profile.prefix
    if (profile.startService && unavailable)
      throw new ProfileError('无法读取以前的启动前缀，请重新填写')
    return {
      profile,
      connection: {
        ...account,
        prefix: profile.prefix,
        startService: profile.startService,
        ...(unavailable ? { prefixUnavailable: true } : {}),
        ...(same && existing.stopped
          ? { resume: true }
          : same && existing.autoPort && autoPort && account.port
            ? { resume: 'managed' }
            : {}),
      },
    }
  }
  // Service operations can update every saved entry for a single endpoint.
  // Do not let a failed write leak a new port or a stop flag into a later save.
  function editProfiles(edit) {
    const previous = db.profiles
    db.profiles = previous.map((p) => ({ ...p }))
    try {
      if (edit()) save()
    } catch (error) {
      db.profiles = previous
      throw error
    }
  }
  function remember(profile, protectedIDs = []) {
    // Keep plugin settings across reconnects without exposing them in connection history.
    let existing = db.profiles.find((p) => p.id === profile.id)
    // Clearing a pinned port may discover another instance. Keep the old
    // profile and its private plugin settings separate in that case.
    if (
      existing &&
      !existing.autoPort &&
      profile.autoPort &&
      port(existing.port) !== profile.port
    ) {
      profile = { ...profile, id: randomUUID(), workspace: emptyWorkspace() }
      existing = undefined
    }
    // Selection or removal may have happened while SSH was starting.
    if (existing?.workspace) profile.workspace = existing.workspace
    editProfiles(() => {
      const saved = { ...existing, ...profile, stopped: false }
      if (profile.prefix) delete saved.secret
      db.profiles = [saved, ...db.profiles.filter((p) => p.id !== profile.id)]
      while (db.profiles.length > 30) {
        const index = db.profiles.findLastIndex(
          (p) =>
            p.id !== profile.id && !protectedIDs.includes(p.id) && !p.workspace?.projects?.length,
        )
        if (index < 0) break
        db.profiles.splice(index, 1)
      }
      updateService(profile, false)
      return true
    })
    return profile
  }
  function updateService(profile, stopped) {
    let changed = false
    for (const saved of db.profiles) {
      if (!sameLogin(saved, profile)) continue
      // Reconnection may move an automatic service but must not overwrite
      // the current workspace or plugin settings with an old snapshot.
      if (!stopped && saved.id === profile.id && saved.port !== profile.port) {
        saved.port = profile.port
        changed = true
      }
      // A stop issued from a new form must silence matching history too.
      if (
        profile.port &&
        Number(saved.port) === profile.port &&
        (!!saved.stopped !== stopped || saved.stopPending)
      ) {
        saved.stopped = stopped
        delete saved.stopPending
        changed = true
      }
    }
    return changed
  }
  function workspace(id, ctx) {
    const profile = db.profiles.find((p) => p.id === id)
    if (
      !profile ||
      !Array.isArray(ctx.projects) ||
      !ctx.projects.every(validPath) ||
      (ctx.directory && !ctx.projects.includes(ctx.directory)) ||
      !/^[a-zA-Z0-9_-]{0,200}$/.test(ctx.sessionID || '')
    )
      throw Error('工作区参数无效')
    if (ctx.focus) db.lastHost = id
    if (ctx.focus && db.resumeHosts?.includes(id))
      db.resumeHosts = [id, ...db.resumeHosts.filter((key) => key !== id)]
    profile.workspace = {
      projects: [...new Set(ctx.projects)],
      ...(Number.isSafeInteger(ctx.inspectorWidth) && ctx.inspectorWidth >= 270
        ? { inspectorWidth: ctx.inspectorWidth }
        : {}),
      directory: ctx.directory || '',
      sessionID: ctx.sessionID || '',
      ...(Array.isArray(ctx.selections) && {
        selections: ctx.selections
          .filter(
            (pair) =>
              Array.isArray(pair) &&
              pair.length === 2 &&
              ctx.projects.includes(pair[0]) &&
              typeof pair[1] === 'string' &&
              /^[a-zA-Z0-9_-]{1,200}$/.test(pair[1]),
          )
          .slice(0, ctx.projects.length),
      }),
    }
    if (profile.pending)
      profile.pending = profile.pending.filter(([dir]) => ctx.projects.includes(dir))
    if (profile.agentLinks)
      profile.agentLinks = profile.agentLinks.filter((link) =>
        ctx.projects.includes(link.directory),
      )
    syncProjects()
    save()
  }
  // These are bookmarks, not transcripts. Only the main process can bind a
  // native ID observed on a live stream. No inferred title or prompt goes here.
  function agentLink({ id, directory, sessionID }, change) {
    const engine = cliEngine(sessionID)
    if (!engine || sessionID === engine.draft) throw Error('会话引擎无效')
    const profile = db.profiles.find((p) => p.id === id)
    if (!profile?.workspace?.projects.includes(directory)) throw Error('项目已变化')
    const links = profile.agentLinks || []
    const current = links.find((s) => s.directory === directory && s.sessionID === sessionID)
    if (!change) return current
    const next = links.filter((s) => s !== current)
    if (change.nativeID) {
      if (current && current.nativeID !== change.nativeID) throw Error('会话已变化')
      if (
        next.some(
          (s) =>
            s.directory === directory &&
            cliEngine(s.sessionID) === engine &&
            s.nativeID === change.nativeID,
        )
      )
        throw Error('远端会话已关联，请打开原会话')
      next.push({
        directory,
        sessionID,
        nativeID: change.nativeID,
        updated: Date.now(),
        ...(change.model && { model: change.model }),
        ...(change.mode && change.mode !== 'agent' && { mode: change.mode }),
      })
    } else if (!change.remove) throw Error('缺少会话 ID')
    profile.agentLinks = next
    try {
      save()
    } catch (error) {
      profile.agentLinks = links
      throw error
    }
  }
  return {
    read,
    connectionTimeout: () => db.preferences.connectionTimeout,
    agentLink,
    agentSessions() {
      return db.profiles.flatMap((p) =>
        (p.agentLinks || []).map(({ directory, sessionID, updated, mode, model }) => ({
          id: p.id,
          directory,
          sessionID,
          updated,
          ...(mode && { mode }),
          ...(model && { model }),
        })),
      )
    },
    prepare,
    remember,
    service(profile, stopped) {
      editProfiles(() => updateService(profile, stopped))
    },
    beginStop(profile) {
      // Persist before dispatch so quitting mid-stop cannot relaunch the service.
      // Only a confirmed pre-signal failure may roll this change back.
      const changed = new Set(
        db.profiles
          .filter((p) => !p.stopped && sameLogin(p, profile) && Number(p.port) === profile.port)
          .map((p) => p.id),
      )
      if (changed.size)
        editProfiles(() => {
          for (const p of db.profiles) {
            if (!changed.has(p.id)) continue
            p.stopped = true
            p.stopPending = true
          }
          return true
        })
      return () => {
        if (!changed.size) return
        editProfiles(() => {
          for (const p of db.profiles) {
            if (changed.has(p.id) && sameLogin(p, profile) && Number(p.port) === profile.port) {
              p.stopped = false
              delete p.stopPending
            }
          }
          return true
        })
      }
    },
    workspace,
    preference({ key, value, id }) {
      const profile = db.profiles.find((p) => p.id === id)
      let target = db.preferences
      if (
        key === 'alias' &&
        profile &&
        typeof value === 'string' &&
        value.length <= 64 &&
        !/[\x00-\x1f\x7f]/.test(value)
      ) {
        value = value.trim()
        target = profile
      } else if (key === 'auto' && profile && typeof value === 'boolean') {
        target = profile
      } else if (key === 'pending' && profile && Array.isArray(value)) {
        // A hint for choosing which tunnels to restore, never a source of live state.
        value = value.filter(
          ([dir, ids]) =>
            profile.workspace.projects.includes(dir) &&
            Array.isArray(ids) &&
            ids.length &&
            ids.every((s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(s)),
        )
        target = profile
      } else if (key === 'displayName') {
        if (!validDisplayName(value)) throw Error('本地显示名无效')
        value = value.trim()
      } else if (key === 'statusLayout') {
        value = statusLayout(value)
        if (!value) throw Error('插件状态项布局无效')
      } else if (key === 'connectionTimeout') {
        if (!waitOptions.includes(value)) throw Error('连接等待时间无效')
      } else if (key === 'sidebarWidth') {
        if (value !== null && !validSidebarWidth(value)) throw Error('侧栏宽度无效')
      } else if (['folded', 'order'].includes(key) && Array.isArray(value)) {
        const known = new Set(db.preferences.order)
        value = [...new Set(value.filter((k) => known.has(k)))]
        if (key === 'order') value = [...new Set([...value, ...known])]
      } else if (!Object.hasOwn(defaults, key) || typeof value !== 'boolean') {
        throw Error('设置内容不合法')
      }
      const previous = target[key]
      if (JSON.stringify(previous) === JSON.stringify(value)) return
      target[key] = value
      try {
        save()
      } catch (error) {
        target[key] = previous
        throw error
      }
    },
    opened(id, open, previousID) {
      if (open && !previousID && db.resumeHosts?.includes(id)) return
      const ids = new Set(db.profiles.map((p) => p.id))
      const rest = (db.resumeHosts || []).filter(
        (key) => key !== id && key !== previousID && ids.has(key),
      )
      const previous = db.resumeHosts
      db.resumeHosts = open ? [id, ...rest] : rest
      try {
        save()
      } catch (error) {
        db.resumeHosts = previous
        throw error
      }
    },
    cacheLimit(value) {
      if (!cacheLimits.includes(value)) throw Error('缓存容量无效')
      const previous = db.cacheLimit
      db.cacheLimit = value
      try {
        save()
      } catch (error) {
        db.cacheLimit = previous
        throw error
      }
    },
    settings(plugin, { id, directory, value }) {
      const profile = db.profiles.find((p) => p.id === id)
      if (
        !profile ||
        !validPath(directory) ||
        directory === '/' ||
        profile.workspace.directory !== directory ||
        !profile.workspace.projects.includes(directory)
      )
        throw Error('项目已变化或目录无效，请重新打开设置')
      const previous = profile.pluginSettings
      const projects = previous?.[plugin] || {}
      if (value === undefined) return { value: projects[directory], legacy: profile.quickApproval }
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        JSON.stringify(value).length > 1500000
      )
        throw Error('插件设置无效或过大')
      profile.pluginSettings = { ...previous, [plugin]: { ...projects, [directory]: value } }
      try {
        save()
      } catch (error) {
        profile.pluginSettings = previous
        throw error
      }
      return { value }
    },
    forget(id) {
      db.profiles = db.profiles.filter((p) => p.id !== id)
      if (db.resumeHosts) db.resumeHosts = db.resumeHosts.filter((key) => key !== id)
      if (db.lastHost === id) delete db.lastHost
      syncProjects()
      save()
    },
    theme(theme) {
      if (['dark', 'light', 'system'].includes(theme)) {
        db.theme = theme
        save()
      }
    },
  }
}
module.exports = { createStore, sameLogin, ProfileError }
