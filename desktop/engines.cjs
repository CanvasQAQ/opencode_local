'use strict'

// Shared by the renderer, cache and main process. OpenCode keeps its original
// IDs (including the empty new-chat draft). CLI IDs are local navigation keys.
// A native resume ID is never a navigation key or a renderer-supplied argument.
function cli(value, label) {
  const prefix = 'cli_' + value + '_'
  return { value, label, prefix, draft: prefix + 'new' }
}
const defaultEngine = { value: 'opencode', label: 'OpenCode', draft: '' }
const engines = [defaultEngine, cli('cursor', 'Cursor')]
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function cliEngine(id) {
  if (typeof id !== 'string' || !id.startsWith('cli_')) return
  return engines.find(
    ({ prefix, draft }) =>
      prefix && (id === draft || (id.startsWith(prefix) && uuid.test(id.slice(prefix.length)))),
  )
}

module.exports = { engines, defaultEngine, cliEngine, uuid }
