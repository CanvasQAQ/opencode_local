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
  function read() {
    return {
      theme: db.theme,
      profiles: db.profiles.map(({ secret, ...p }) => ({ ...p, hasSecret: !!secret })),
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
      sshPort: raw.sshPort ? Number(raw.sshPort) : undefined,
      port: Number(raw.port || 4096),
      username: value('username').trim() || 'opencode',
    }
    const same = existing && Object.entries(account).every(([k, v]) => existing[k] === v)
    let saved = {}
    if (same && existing.secret && !raw.clearSecrets) {
      try {
        saved = JSON.parse(safe.decryptString(Buffer.from(existing.secret, 'base64')))
      } catch {
        throw Error('无法解锁已保存的设置，请清除后重新填写')
      }
    }
    const profile = {
      ...account,
      id: same ? existing.id : randomUUID(),
      auto: raw.auto === true,
      startService: raw.startService === true,
      trustConfiguredModels: raw.trustConfiguredModels === true,
      workspace: same ? existing.workspace : { projects: [], directory: '', sessionID: '' },
    }
    const credentials = {
      prefix: profile.startService ? value('prefix', 1024).trim() || saved.prefix || '' : '',
      password: value('password', 4096) || saved.password || '',
    }
    if (profile.startService && !credentials.prefix) throw Error('请填写启动前缀')
    if (credentials.prefix || credentials.password) {
      if (!safe.isEncryptionAvailable()) throw Error('系统凭据存储不可用，无法安全保存')
      profile.secret = safe.encryptString(JSON.stringify(credentials)).toString('base64')
    }
    return { profile, connection: { ...account, ...credentials, startService: profile.startService } }
  }
  function remember(profile) {
    db.profiles = [profile, ...db.profiles.filter((p) => p.id !== profile.id)].slice(0, 30)
    save()
  }
  function workspace(id, ctx) {
    const profile = db.profiles.find((p) => p.id === id)
    if (
      !profile ||
      !Array.isArray(ctx.projects) ||
      !ctx.projects.every(validPath) ||
      ctx.projects.length > 200 ||
      (ctx.directory && !ctx.projects.includes(ctx.directory)) ||
      !/^[a-zA-Z0-9_-]{0,200}$/.test(ctx.sessionID || '')
    )
      throw Error('工作区参数无效')
    profile.workspace = {
      projects: [...new Set(ctx.projects)],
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
