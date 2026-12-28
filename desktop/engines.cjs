'use strict'

// Shared by the renderer, cache and main process. OpenCode keeps its original
// IDs (including the empty new-chat draft). CLI IDs are local navigation keys.
// A native resume ID is never a navigation key or a renderer-supplied argument.
function cli(value, label) {
  const prefix = 'cli_' + value + '_'
  return { value, label, prefix, draft: prefix + 'new' }
}
const defaultEngine = { value: 'opencode', label: 'OpenCode', draft: '' }
const cursor = {
  ...cli('cursor', 'Cursor'),
  validModel: validCursorModel,
  modes: [
    { value: 'agent', label: 'Agent', detail: '运行命令和修改文件' },
    { value: 'plan', label: 'Plan', detail: '分析并制定计划' },
    { value: 'ask', label: 'Ask', detail: '提问和解释代码' },
  ],
}
const engines = [defaultEngine, cursor]
// Cursor accepts model slugs and parameterized IDs such as name[effort=high].
// Keep IDs single arguments even when entered manually or restored from disk.
function validCursorModel(id) {
  return (
    typeof id === 'string' &&
    id.length <= 240 &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]*(?:\[[\w.-]+=[\w.-]+(?:,[\w.-]+=[\w.-]+)*\])?$/.test(id)
  )
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function cliEngine(id) {
  if (typeof id !== 'string' || !id.startsWith('cli_')) return
  return engines.find(
    ({ prefix, draft }) =>
      prefix && (id === draft || (id.startsWith(prefix) && uuid.test(id.slice(prefix.length)))),
  )
}

module.exports = { engines, defaultEngine, cursor, validCursorModel, cliEngine, uuid }
