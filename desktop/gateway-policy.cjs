'use strict'

const { posix } = require('node:path')

// Only the paths used by the desktop application are routable. In particular,
// do not forward unknown requests to serve's fallback web application.
const routes = [
  [
    'GET',
    /^\/(global\/health|global\/event|event|path|project|project\/current|agent|provider|config|config\/providers|command|skill|mcp|lsp|formatter|permission|question|file\/status|vcs|vcs\/status|experimental\/worktree)$/,
  ],
  ['GET', /^\/project\/[\w-]+\/directories$/],
  ['GET', /^\/file(\/content)?$/, 'path'],
  ['GET', /^\/find$/, 'pattern'],
  ['GET', /^\/find\/file$/, 'query dirs type limit'],
  ['GET', /^\/find\/symbol$/, 'query'],
  ['GET', /^\/vcs\/diff$/, 'mode context'],
  ['GET', /^\/experimental\/session$/, 'archived limit'],
  ['GET', /^\/session$/, 'scope path roots start search limit'],
  ['GET', /^\/session\/[\w-]+(\/children|\/todo|\/message\/[\w-]+)?$/],
  ['GET', /^\/session\/[\w-]+\/diff$/, 'messageID'],
  ['GET', /^\/session\/[\w-]+\/message$/, 'limit before'],
  ['POST', /^\/session$/],
  ['PATCH', /^\/session\/[\w-]+$/],
  ['DELETE', /^\/session\/[\w-]+(\/message\/[\w-]+)?$/],
  [
    'POST',
    /^\/session\/[\w-]+\/(message|prompt_async|abort|fork|summarize|command|revert|unrevert)$/,
  ],
  ['POST', /^\/permission\/[\w-]+\/reply$/],
  ['POST', /^\/question\/[\w-]+\/(reply|reject)$/],
  ['GET', /^\/pty(\/[\w-]+)?$/],
  ['POST', /^\/pty(\/[\w-]+\/connect-token)?$/],
  ['PUT', /^\/pty\/[\w-]+$/],
  ['DELETE', /^\/pty\/[\w-]+$/],
  ['WS', /^\/pty\/[\w-]+\/connect$/, 'cursor ticket'],
]

class InvalidRequest extends Error {
  constructor(status = 400) {
    super('Invalid request')
    this.status = status
  }
}
function check(ok, status) {
  if (!ok) throw new InvalidRequest(status)
}
const isString = (s) => typeof s === 'string'
const isLabel = (s) => isString(s) && s.length > 0 && s.length <= 512 && !/[\x00-\x1f\x7f]/.test(s)
const isObject = (o) => !!o && typeof o === 'object' && !Array.isArray(o)
const isID = (s) => isLabel(s) && /^[\w-]+$/.test(s)
const keys = (obj, fields) =>
  check(
    isObject(obj) && Object.keys(obj).every((k) => fields.split(' ').includes(k) && k !== ''),
    403,
  )
function safePath(path, directory) {
  check(isString(path) && path.length > 0 && path.length <= 4096 && !/[\x00-\x1f\x7f\\]/.test(path))
  check(!path.split('/').includes('..'), 403)
  if (path.startsWith('/') && directory !== undefined) {
    check(directory && !posix.relative(directory, path).split('/').includes('..'), 403)
  }
}
function parseRoute(req, websocket = false) {
  const method = websocket ? 'WS' : req.method
  const [raw, search = ''] = req.url.split(/\?(.*)/s)
  check(raw.startsWith('/api/') && raw.length <= 2048 && !/[#%]/.test(raw), 403)
  const path = raw.slice(4)
  const route = routes.find(([m, re]) => method === m && re.test(path))
  check(route && !(method !== 'GET' && /^\/(session\/status|pty\/shells)(\/|$)/.test(path)), 403)
  const query = new URLSearchParams(search)
  const names = (route[2] || '').split(' ')
  const seen = new Set()
  for (const [name, value] of query) {
    check(name && !seen.has(name) && (name === 'directory' || names.includes(name)), 403)
    seen.add(name)
    check(!/[\x00-\x1f\x7f]/.test(value) && value.length <= 8192)
    if (['limit', 'context', 'start'].includes(name)) check(/^\d{1,15}$/.test(value))
    if (name === 'cursor') check(/^(?:-1|\d{1,16})$/.test(value))
    if (name === 'mode') check(['git', 'branch'].includes(value))
    if (name === 'archived') check(value === 'true')
    if (name === 'scope') check(value === 'project')
    if (name === 'type') check(['file', 'directory'].includes(value))
    if (name === 'dirs' || name === 'roots') check(['true', 'false'].includes(value))
    if (name === 'messageID') check(isID(value))
  }
  if (req.headers['x-opencode-directory']) {
    let fromHeader
    try {
      fromHeader = decodeURIComponent(req.headers['x-opencode-directory'])
    } catch {
      throw new InvalidRequest()
    }
    check(!query.has('directory') || query.get('directory') === fromHeader)
    query.set('directory', fromHeader)
  }
  const directory = query.get('directory') || ''
  if (query.has('directory')) {
    check(directory.startsWith('/'))
    safePath(directory)
  }
  if (path === '/file' || path === '/file/content') safePath(query.get('path'), directory)
  if (path === '/session' && query.has('path')) safePath(query.get('path'), directory)
  if (path.startsWith('/global/')) query.delete('directory')
  // The /provider route includes a public catalog. Resolve the UI's request
  // against the connected server's configured provider list instead.
  const target = path === '/provider' ? '/config/providers' : path
  return {
    path,
    directory,
    remote: target + (query.size ? '?' + query.toString() : ''),
  }
}

function validateParts(parts, directory, filesOnly = false) {
  check(Array.isArray(parts) && parts.length <= 512)
  for (const item of parts) {
    check(isObject(item) && (item.id === undefined || isID(item.id)))
    if (item.type === 'file') {
      keys(item, 'id type mime filename url source')
      check(isLabel(item.mime) && isString(item.url))
      if (item.filename !== undefined) check(isLabel(item.filename))
      if (item.url.startsWith('file:///')) {
        const path = item.url.slice(7).split(/[?#]/)[0]
        let decoded
        try {
          decoded = decodeURIComponent(path)
        } catch {
          throw new InvalidRequest()
        }
        safePath(decoded, directory)
      } else {
        check(/^data:[\w.+/-]+(?:;charset=[\w-]+)?(?:;base64)?,/i.test(item.url), 403)
      }
      if (item.source !== undefined) {
        keys(item.source, 'type text path range name kind')
        check(['file', 'symbol'].includes(item.source.type), 403)
        safePath(item.source.path, directory)
      }
    } else if (!filesOnly && item.type === 'text') {
      keys(item, 'id type text')
      check(isString(item.text))
    } else if (!filesOnly && item.type === 'agent') {
      keys(item, 'id type name source')
      check(isLabel(item.name))
    } else throw new InvalidRequest(403)
  }
}

function validateBody({ path, directory }, body, policy) {
  check(isObject(body))
  const action = path.split('/').at(-1)
  const model = (providerID, modelID, variant) => {
    check(isLabel(providerID) && !providerID.includes('/') && isLabel(modelID))
    const variants = policy.models?.get(providerID + '/' + modelID)
    check(variants && (variant === undefined || variants.has(variant)), 403)
  }
  if (path === '/session') {
    keys(body, 'title parentID agent model')
    if (body.title !== undefined) check(isString(body.title))
    if (body.agent !== undefined) check(isLabel(body.agent))
    if (body.parentID !== undefined) check(isID(body.parentID))
    if (body.model !== undefined) {
      keys(body.model, 'providerID id variant')
      model(body.model.providerID, body.model.id, body.model.variant)
    }
  } else if (/^\/session\/[^/]+$/.test(path)) {
    keys(body, 'title time')
    if (body.title !== undefined) check(isString(body.title))
    if (body.time !== undefined) {
      keys(body.time, 'archived')
      check(
        body.time.archived == null ||
          (Number.isSafeInteger(body.time.archived) && body.time.archived >= 0),
      )
    }
  } else if (path.startsWith('/session/')) {
    if (body.agent !== undefined) check(isLabel(body.agent))
    if (body.messageID !== undefined) check(isID(body.messageID))
    if (action === 'prompt_async' || action === 'message') {
      keys(body, 'messageID agent model variant parts')
      check(body.model !== undefined || body.variant === undefined, 403)
      if (body.model !== undefined) {
        keys(body.model, 'providerID modelID')
        model(body.model.providerID, body.model.modelID, body.variant)
      }
      validateParts(body.parts, directory)
    } else if (action === 'command') {
      keys(body, 'messageID agent model variant command arguments parts')
      check(isLabel(body.command) && policy.commands?.has(body.command), 403)
      check(isString(body.arguments))
      if (body.parts !== undefined) validateParts(body.parts, directory, true)
      if (body.model !== undefined) {
        const variants = policy.models?.get(body.model)
        check(variants && (body.variant === undefined || variants.has(body.variant)), 403)
      } else check(body.variant === undefined, 403)
    } else if (action === 'fork') keys(body, 'messageID')
    else if (action === 'revert') {
      keys(body, 'messageID partID')
      check(isID(body.messageID) && (body.partID === undefined || isID(body.partID)))
    } else if (action === 'summarize') {
      keys(body, 'providerID modelID auto')
      check(body.auto === undefined || typeof body.auto === 'boolean')
      model(body.providerID, body.modelID)
    } else keys(body, '')
  } else if (path.startsWith('/permission/')) {
    keys(body, 'reply message')
    check(['once', 'always', 'reject'].includes(body.reply), 403)
    check(body.message === undefined || isString(body.message))
  } else if (path.startsWith('/question/') && action === 'reply') {
    keys(body, 'answers')
    check(
      Array.isArray(body.answers) &&
        body.answers.every((row) => Array.isArray(row) && row.every(isString)),
    )
  } else if (path === '/pty') {
    keys(body, 'title cwd')
    if (body.title !== undefined) check(isLabel(body.title))
    if (body.cwd !== undefined) safePath(body.cwd, directory)
  } else if (/^\/pty\/[^/]+$/.test(path)) {
    keys(body, 'title size')
    if (body.title !== undefined) check(isLabel(body.title))
    if (body.size !== undefined) {
      keys(body.size, 'rows cols')
      check(
        [body.size.rows, body.size.cols].every((n) => Number.isInteger(n) && n > 0 && n <= 4096),
      )
    }
  } else keys(body, '')
}

const pick = (obj, fields) =>
  Object.fromEntries(
    fields
      .split(' ')
      .filter((k) => Object.hasOwn(obj, k))
      .map((k) => [k, obj[k]]),
  )
const blockedCommands =
  /(?:^|[\s:/.\-_])(unshare|share|publish|login|logout|auth|connect|provider|config|settings|upgrade|update|tunnel|relay|install|export|sync)(?:$|[\s:/.\-_])/i

function publicProviders(data, policy, trustConfiguredModels, legacy) {
  const providers = [],
    defaults = Object.create(null),
    allowed = new Map()
  for (const provider of data.providers) {
    if (!isLabel(provider.id) || provider.id.includes('/')) continue
    const models = Object.create(null)
    const defaultID = data.default?.[provider.id]
    for (const [id, src] of Object.entries(provider.models || {})) {
      if (!isLabel(id) || (!trustConfiguredModels && id !== defaultID) || !isObject(src)) continue
      const variantNames = Object.keys(src.variants || {}).filter(
        (v) => isLabel(v) && !src.variants[v]?.disabled,
      )
      allowed.set(provider.id + '/' + id, new Set(variantNames))
      models[id] = {
        id,
        providerID: provider.id,
        name: src.name || id,
        limit: pick(src.limit || {}, 'context input output'),
        capabilities: {
          ...pick(src.capabilities || {}, 'reasoning toolcall attachment'),
          input: pick(src.capabilities?.input || {}, 'text audio image video pdf'),
          output: pick(src.capabilities?.output || {}, 'text audio image video pdf'),
        },
        variants: Object.fromEntries(variantNames.map((v) => [v, {}])),
      }
    }
    if (Object.keys(models).length) {
      providers.push({
        id: provider.id,
        name: provider.name || provider.id,
        models,
      })
      if (models[defaultID]) defaults[provider.id] = defaultID
    }
  }
  policy.models = allowed
  return legacy
    ? {
        all: providers,
        default: defaults,
        connected: providers.map((p) => p.id),
      }
    : { providers, default: defaults }
}

function publicData(path, data, policy, trustConfiguredModels) {
  switch (path) {
    case '/config':
      return Object.fromEntries(
        ['default_agent', 'model']
          .filter((key) => isLabel(data?.[key]))
          .map((key) => [key, data[key]]),
      )
    case '/provider':
    case '/config/providers':
      return publicProviders(data, policy, trustConfiguredModels, path === '/provider')
    case '/agent':
      return data
        .filter((a) => !a.hidden)
        .map((a) => ({
          ...pick(a, 'name description mode native color'),
          ...(isObject(a.model) && isLabel(a.model.providerID) && isLabel(a.model.modelID)
            ? { model: pick(a.model, 'providerID modelID') }
            : {}),
        }))
    case '/command': {
      const commands = data
        .filter((c) => isLabel(c.name) && !blockedCommands.test(c.name))
        .map((c) => pick(c, 'name description agent source subtask hints'))
      policy.commands = new Set(commands.map((c) => c.name))
      return commands
    }
    case '/skill':
      return data
        .filter((s) => isLabel(s.name) && !blockedCommands.test(s.name))
        .map((s) => pick(s, 'name description'))
    case '/mcp':
      return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, { status: v.status }]))
    case '/project':
      return data.map((p) => pick(p, 'id name worktree vcs time sandboxes'))
    case '/project/current':
      return pick(data, 'id name worktree vcs time sandboxes')
    case '/global/health':
      return pick(data, 'healthy version')
    case '/path':
      return pick(data, 'home directory worktree')
    default:
      return data
  }
}

module.exports = { InvalidRequest, parseRoute, validateBody, publicData }
