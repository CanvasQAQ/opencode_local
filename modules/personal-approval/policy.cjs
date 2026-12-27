'use strict'
const { hasToolCall, runningTool, readParts } = require('../auto-approval/request.cjs')
const { requiresReview } = require('./deletions.cjs')

const isShell = (name) => /^(?:bash|shell|shell_command|sh|zsh|powershell|pwsh)$/i.test(name)
const text = (value) => typeof value === 'string' && value.trim()

function commands(data) {
  return [data?.command, data?.cmd, data?.script].filter(text)
}

function needsTool(item) {
  return (
    (isShell(item.permission) ||
      item.permission === 'external_directory' ||
      item.permission === 'doom_loop') &&
    !commands(item.metadata).length &&
    hasToolCall(item)
  )
}

function fromParts(item, parts) {
  if (!needsTool(item)) return item
  const part = runningTool(item, parts)
  if (!part) return null
  if (!isShell(part.tool)) return isShell(item.permission) ? null : item
  const input = commands(part.state.input)
  if (!input.length) return null
  return { ...item, metadata: { ...item.metadata, command: input[0] } }
}

async function resolveRequest(item, api, signal) {
  if (!needsTool(item)) return item
  return fromParts(item, await readParts(item, api, signal))
}

function matchApproval(item, rules) {
  if (!rules?.enabled || item.questions) return null
  const patterns = Array.isArray(item.patterns) ? item.patterns.filter(text) : []
  const raw = [...commands(item.metadata), ...commands(item.metadata?.input)]
  if (raw.some((command) => requiresReview(command))) return null
  if (isShell(item.permission)) {
    // Some servers only expose individual commands as permission patterns.
    if (!raw.length && !patterns.some((p) => p.trim() !== '*')) return null
    if (patterns.some((pattern) => requiresReview(pattern))) return null
  }
  return { label: raw[0] || patterns.join(' · ') || item.permission }
}

module.exports = { fromParts, resolveRequest, matchApproval }
