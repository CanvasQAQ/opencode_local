'use strict'

const { stripVTControlCharacters } = require('node:util')
const { cursorIssue } = require('./cursor-agent.cjs')
const { validCursorModel } = require('./engines.cjs')

// Only model IDs and labels cross IPC. Ignore banners, usage tips, diagnostics
// and unrecognized fields (some CLI versions write the list to stderr).
function parseModels(output) {
  const rows = new Map()
  function add(id, label, selected, fallback) {
    if (!validCursorModel(id) || rows.size >= 512) return
    const name = typeof label === 'string' ? label.trim() : id
    if (!name || name.length > 160 || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name))
      return
    const model = { key: id, name }
    if (selected) model.current = true
    if (fallback) model.default = true
    rows.set(id, model)
  }
  const clean = stripVTControlCharacters(output).trim()
  if (clean.startsWith('[') || clean.startsWith('{')) {
    try {
      const data = JSON.parse(clean)
      const list = Array.isArray(data) ? data : data.models
      if (Array.isArray(list)) {
        for (const m of list) {
          if (typeof m === 'string') add(m)
          else if (m) add(m.id || m.modelId, m.displayName || m.name, m.current, m.default)
        }
      }
    } catch {}
  }
  for (const raw of clean.split(/[\r\n]+/)) {
    const line = raw.trim()
    const row = line.match(/^(?:[•*✓›❯-]\s+)?(\S+)\s+[-–—]\s+(.+)$/u)
    if (!row || /^(?:error|warning|usage|tip|debug|info):?$/i.test(row[1])) continue
    const flags = row[2].match(/\s+(?:\((?:current|default)(?:,\s*(?:current|default))?\)\s*)+$/i)
    const name = flags ? row[2].slice(0, flags.index) : row[2]
    add(
      row[1],
      name,
      /^✓/.test(line) || /current/i.test(flags?.[0] || ''),
      /default/i.test(flags?.[0] || ''),
    )
  }
  // A suffix alone can be part of a model's name. Group only explicit
  // effort parameters or multiple related slugs with a listed base. The
  // selected value is always an exact ID from this account's live catalog.
  const groups = new Map()
  const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  for (const item of rows.values()) {
    const params = item.key.match(/^(.+)\[([^\]]+)\]$/)
    let parent, level
    if (params) {
      const options = params[2].split(',')
      level = options.find((field) => field.startsWith('effort='))?.slice(7)
      const rest = options.filter((field) => !field.startsWith('effort='))
      parent = params[1] + (rest.length ? '[' + rest.join(',') + ']' : '')
    } else {
      const split = item.key.lastIndexOf('-')
      if (split < 1) continue
      parent = item.key.slice(0, split)
      level = item.key.slice(split + 1)
    }
    const base = rows.get(parent)
    if (!base || !levels.includes(level)) continue
    if (!groups.has(base)) groups.set(base, new Map())
    groups.get(base).set(level, item)
  }
  for (const [base, variants] of groups) {
    if (variants.size < 2 && !variants.values().next().value.key.includes('effort=')) continue
    for (const level of levels) {
      const variant = variants.get(level)
      if (!variant || groups.has(variant)) continue
      base.variants ??= {}
      base.variants[level] = variant.key
      variant.base = base.key
      variant.effort = level
    }
  }
  return [...rows.values()]
}

async function inspectCursor(host, directory, signal, onCapabilities = () => {}) {
  let issue
  async function query(option, ms) {
    const lines = []
    try {
      const code = await host.runAgent(
        { directory, argv: ['cursor-agent', option], inspect: true },
        (line) => lines.push(line),
        AbortSignal.any([signal, AbortSignal.timeout(ms)]),
      )
      const text = lines.join('\n')
      if (code === 0) return text
      if (option !== '--help') issue ||= cursorIssue(text)
    } catch (error) {
      signal.throwIfAborted()
      if (error.message?.includes('远端未找到 cursor-agent'))
        issue = '远端未找到 cursor-agent，请检查安装路径'
    }
    return ''
  }
  // Only the local help is needed before starting a turn. Account model
  // discovery can be much slower and must not hold a ready prompt.
  const help = query('--help', 5000).then((text) => {
    const known = text.includes('--print') && text.includes('--output-format')
    const flags = {
      partial: !known || text.includes('--stream-partial-output'),
      modes: !known || /--mode\b/.test(text),
      model: !known || /--model\b/.test(text),
    }
    onCapabilities(flags)
    return { flags, modelsCommand: /^\s*models\s+\S/im.test(text) }
  })
  const [support, output] = await Promise.all([help, query('--list-models', 12000)])
  signal.throwIfAborted()
  let models = parseModels(output)
  // On a CLI without the subcommand, "models" could become a real prompt.
  if (!models.length && support.modelsCommand) {
    models = parseModels(await query('models', 8000))
    signal.throwIfAborted()
  }
  return {
    models,
    ...support.flags,
    model: support.flags.model || models.length > 0,
    ...(!models.length && issue && { issue }),
  }
}

module.exports = { inspectCursor, parseModels }
