const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const validPath = (p) =>
  typeof p === 'string' &&
  p.startsWith('/') &&
  p.length <= 4096 &&
  !/[\x00-\x1f\x7f]/.test(p) &&
  !p.split('/').includes('..')
function createStore(dir, safe) {
  const file = path.join(dir, 'profiles.json')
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
    const {
      username,
      password,
      sshPort,
      trustConfiguredModels,
      hasSecret,
      clearSecrets,
      ...profile
    } = p
    if (
      [
        'username',
        'password',
        'sshPort',
        'trustConfiguredModels',
        'hasSecret',
        'clearSecrets',
      ].some((key) => key in p)
    )
      migrated = true
    if (profile.secret) {
      try {
        const previous = JSON.parse(safe.decryptString(Buffer.from(profile.secret, 'base64')))
        if (profile.prefix === undefined) profile.prefix = String(previous.prefix || '')
        delete profile.secret
        migrated = true
      } catch {}
    }
    return profile
  })
  if (migrated) save()
  function read() {
    return {
      theme: db.theme,
      profiles: db.profiles.map(
        ({ id, host, user, port, prefix, auto, startService, workspace, secret }) => ({
          id,
          host,
          user,
          port,
          auto,
          startService,
          workspace,
          prefix: prefix || '',
          ...(secret ? { prefixUnavailable: true } : {}),
        }),
      ),
    }
  }
  function prepare(raw) {
    const existing = db.profiles.find((p) => p.id === raw.id)
    const value = (name, limit = 255) => {
      const s = String(raw[name] ?? '')
      if (s.length > limit || /[\x00-\x1f\x7f]/.test(s)) throw Error('设置内容不合法')
      return s
    }
    const account = {
      host: value('host').trim(),
      user: value('user').trim(),
      port: Number(raw.port || 4096),
    }
    const same = existing && Object.entries(account).every(([k, v]) => existing[k] === v)
    const profile = {
      ...account,
      id: same ? existing.id : randomUUID(),
      prefix: value('prefix', 512).trim(),
      auto: raw.auto !== false,
      startService: raw.startService !== false,
      workspace: same ? existing.workspace : { projects: [], directory: '', sessionID: '' },
    }
    if (profile.startService && !profile.prefix)
      throw Error(existing?.secret ? '无法读取以前的启动前缀，请重新填写' : '请填写启动前缀')
    return {
      profile,
      connection: {
        ...account,
        prefix: profile.prefix,
        startService: profile.startService,
      },
    }
  }
  function remember(profile) {
    // Keep plugin settings across reconnects without exposing them in connection history.
    const { secret, ...existing } = db.profiles.find((p) => p.id === profile.id) || {}
    db.profiles = [
      { ...existing, ...profile },
      ...db.profiles.filter((p) => p.id !== profile.id),
    ].slice(0, 30)
    save()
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
    profile.workspace = {
      projects: [...new Set(ctx.projects)],
      ...(Number.isSafeInteger(ctx.inspectorWidth) && ctx.inspectorWidth >= 270
        ? { inspectorWidth: ctx.inspectorWidth }
        : {}),
      directory: ctx.directory || '',
      sessionID: ctx.sessionID || '',
    }
    save()
  }
  return {
    read,
    prepare,
    remember,
    workspace,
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
module.exports = { createStore }
