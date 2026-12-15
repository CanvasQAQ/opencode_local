'use strict'

function directoryRoot(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\x00-\x1f\x7f]/.test(value))
    return null
  const root = value.replace(/\/(?:\*\*|\*)$/, '').replace(/\/+$/, '') || '/'
  if (root.split('/').some((p) => p === '.' || p === '..' || /[*?\[\]{}]/.test(p))) return null
  return root
}
function normalizeRules(value = {}) {
  const lines = (items) => {
    if (!Array.isArray(items) || items.length > 100) throw Error('批准规则最多填写 100 项')
    return [
      ...new Set(
        items.map((v) => {
          if (typeof v !== 'string' || !v.trim() || v.length > 4096 || /[\x00-\x1f\x7f]/.test(v))
            throw Error('批准规则格式无效')
          return v.trim()
        }),
      ),
    ]
  }
  const directories = lines(value.directories || [])
  if (directories.some((d) => !directoryRoot(d))) throw Error('请填写目录绝对路径')
  return {
    enabled: value.enabled === true,
    readOnlyCommands: value.readOnlyCommands === true,
    directories: directories.map(directoryRoot),
    commands: lines(value.commands || []),
  }
}
function readOnlyCommand(command) {
  if (typeof command !== 'string' || /[\r\n;&|<>$`\\(){}*?\[\]~]/.test(command)) return false
  const words = command.trim().split(/\s+/)
  if (words[0] === 'pwd')
    return words.length === 1 || (words.length === 2 && /^-[LP]$/.test(words[1]))
  if (words[0] === 'ls') return words.slice(1).every((w) => /^-[lahAdF1]+$/.test(w))
  if (words[0] !== 'git') return false
  const options = {
    status: /^(?:--short|--branch|--porcelain(?:=v[12])?|-s|-b)$/,
    diff: /^(?:--stat|--name-only|--name-status|--cached|--staged|--no-ext-diff|--no-textconv)$/,
    log: /^(?:--oneline|--graph|--decorate|--all|-\d{1,3}|--max-count=\d{1,3})$/,
    branch: /^(?:--show-current|--list|-a|-r)$/,
  }
  return !!options[words[1]] && words.slice(2).every((w) => options[words[1]].test(w))
}
function matchApproval(item, rules) {
  if (!rules?.enabled || item.questions) return null
  if (item.permission === 'external_directory') {
    if (!Array.isArray(item.patterns) || !item.patterns.length) return null
    const roots = item.patterns.map(directoryRoot)
    if (roots.some((d) => !d)) return null
    const scope = rules.directories.find((approved) =>
      roots.every(
        (requested) =>
          approved === '/' || requested === approved || requested.startsWith(approved + '/'),
      ),
    )
    return scope ? { kind: 'directory', label: scope } : null
  }
  if (!['bash', 'shell'].includes(item.permission)) return null
  const command = typeof item.metadata?.command === 'string' ? item.metadata.command.trim() : ''
  if (!command) return null
  if (rules.commands.includes(command)) return { kind: 'command', label: command }
  if (rules.readOnlyCommands && readOnlyCommand(command))
    return { kind: 'readOnly', label: command }
  return null
}
module.exports = { normalizeRules, matchApproval, directoryRoot, readOnlyCommand }
