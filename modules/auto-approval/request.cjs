'use strict'

// OpenCode may send only split patterns. They lose operators (including pipes)
// and sometimes entire steps, so never reconstruct a command from them.
function needsCommand(item) {
  return (
    ['bash', 'shell'].includes(item.permission) &&
    item.metadata?.command == null &&
    hasToolCall(item)
  )
}

function hasToolCall(item) {
  return (
    [item.sessionID, item.tool?.messageID].every(
      (id) => typeof id === 'string' && /^[\w-]+$/.test(id),
    ) &&
    typeof item.tool.callID === 'string' &&
    !!item.tool.callID
  )
}

function runningTool(item, parts) {
  if (!Array.isArray(parts)) return null
  const calls = parts.filter((p) => p?.type === 'tool' && p.callID === item.tool.callID)
  const part = calls[0]
  if (
    calls.length !== 1 ||
    part.sessionID !== item.sessionID ||
    part.messageID !== item.tool.messageID ||
    part.state?.status !== 'running'
  )
    return null
  return part
}

function fromParts(item, parts) {
  if (!needsCommand(item)) return item
  const part = runningTool(item, parts)
  if (!part || !['bash', 'shell'].includes(part.tool)) return null
  const input = part.state.input
  if (typeof input?.command !== 'string' || !input.command.trim()) return null
  const metadata = { ...item.metadata, command: input.command }
  for (const field of ['workdir', 'cwd', 'directory']) {
    if (input[field] == null) continue
    if (metadata[field] != null && metadata[field] !== input[field]) return null
    metadata[field] = input[field]
  }
  return { ...item, metadata }
}

async function readParts(item, api, signal) {
  const { sessionID, tool } = item
  const message = await api('/session/' + sessionID + '/message/' + tool.messageID, { signal })
  if (
    message?.info?.role !== 'assistant' ||
    message.info.id !== tool.messageID ||
    message.info.sessionID !== sessionID
  )
    return null
  return message.parts
}

async function resolveRequest(item, api, signal) {
  if (!needsCommand(item)) return item
  return fromParts(item, await readParts(item, api, signal))
}

module.exports = { fromParts, resolveRequest, hasToolCall, runningTool, readParts }
