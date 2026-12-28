'use strict'

const { stripVTControlCharacters } = require('node:util')

// Tool traces are transient. Never forward the full event, file bodies,
// environment, MCP payloads or raw diagnostic stream to the web contents.
function excerpt(value, limit = 256) {
  if (typeof value !== 'string') return ''
  const clean = stripVTControlCharacters(value.slice(0, limit + 256))
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*/g, '[已隐藏密钥]')
    .replace(/(https?:\/\/)[^\s/]+@/gi, '$1…@')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{10,}/gi, '[已隐藏]')
    .replace(/(\b(?:bearer|basic)\s+)[\w+/=.-]+/gi, '$1…')
    .replace(
      /(\b[\w-]{0,80}(?:token|password|passwd|secret|api[_-]?key|authorization|cookie)["']?\s*(?:[:=]\s*|\s+))(?:"[^"]*"|'[^']*'|[^\s;&]+)/gi,
      '$1…',
    )
    .trim()
  return clean.length > limit ? clean.slice(0, limit) + '…' : clean
}

function tasks(value) {
  if (!Array.isArray(value)) return
  const items = []
  for (const task of value.slice(0, 100)) {
    const content = excerpt(task?.content ?? task?.text ?? task?.title, 300)
    if (!content) continue
    const state = String(task.status)
      .toLowerCase()
      .replace(/^todo_status_/, '')
      .replace(/[- ]/g, '_')
    const status = ['completed', 'done', 'complete'].includes(state)
      ? 'completed'
      : ['in_progress', 'inprogress', 'running'].includes(state)
        ? 'in_progress'
        : ['canceled', 'cancelled'].includes(state)
          ? 'cancelled'
          : 'pending'
    items.push({ content, status })
  }
  return items
}

function toolEvent(event, known) {
  const info = event.tool_call || event.toolCall
  if (info != null && (typeof info !== 'object' || Array.isArray(info))) return
  const id = event.call_id || event.tool_call_id || event.callId || info?.call_id || info?.id
  if (typeof id !== 'string' || !id || id.length > 256) return
  const kind = info && Object.keys(info).find((key) => /ToolCall$/.test(key))
  const call = (kind && info[kind]) || info?.function || info
  const name = kind?.replace(/ToolCall$/, '') || call?.name || known.get(id)
  if (typeof name !== 'string' || !/^[\w.:-]{1,100}$/.test(name)) return
  known.set(id, name)
  let args = call?.args ?? call?.arguments
  if (typeof args === 'string' && args.length < 65536) {
    try {
      args = JSON.parse(args)
    } catch {}
  }
  const result = call?.result ?? event.result
  const success = result?.success ?? result
  const error = result?.error || result?.failure || call?.error
  const exit = success?.exitCode ?? success?.exit_code ?? error?.exitCode ?? error?.exit_code
  const failed =
    error ||
    event.is_error ||
    result?.success === false ||
    ['error', 'failed'].includes(event.subtype) ||
    (Number.isInteger(exit) && exit !== 0)
  const status = failed
    ? 'error'
    : ['completed', 'finished', 'end'].includes(event.subtype)
      ? 'completed'
      : 'running'
  const tool = { type: 'tool', id, name, status }
  const input = {}
  const file = excerpt(
    args?.path ??
      args?.filePath ??
      args?.file_path ??
      args?.targetFile ??
      args?.target_file ??
      success?.path,
    1024,
  )
  if (file) input.filePath = file
  const details = []
  if (/^(shell|bash|runTerminalCommand|run_terminal_cmd|terminal|exec)$/i.test(name)) {
    const cmd = excerpt(args?.command ?? args?.cmd ?? success?.command, 1500)
    if (cmd) input.command = cmd
    if (Number.isInteger(exit)) details.push('退出码 ' + exit)
    for (const text of [
      success?.stdout ?? success?.output ?? error?.stdout,
      success?.stderr ?? error?.stderr,
    ]) {
      const snippet = excerpt(text, 4096)
      if (snippet) details.push(snippet)
    }
  } else if (/search|grep|glob|^rg$|find/i.test(name)) {
    const query = excerpt(args?.pattern ?? args?.query ?? args?.globPattern ?? args?.glob_pattern)
    if (query) input.query = query
  } else if (/todo/i.test(name)) {
    const items = tasks(success?.todos ?? args?.todos)
    if (items) tool.todos = items
  } else if (/^create_?plan$/i.test(name)) {
    const description = excerpt(args?.name ?? args?.title, 150)
    if (description) input.description = description
    // Plan mode may put its entire Markdown answer here and return only
    // a short preface in result.result. Never substitute arbitrary tool data.
    if (!failed && typeof args?.plan === 'string' && args.plan.trim())
      tool.plan = args.plan.length > 131072 ? args.plan.slice(0, 131072) + '\n\n…' : args.plan
    const items = tasks(args?.todos)
    if (items?.length) tool.todos = items
  } else if (/^(task|subagent)$/i.test(name)) {
    const description = excerpt(args?.description ?? args?.subagent_type ?? args?.subagentType)
    if (description) input.description = description
  } else if (/^mcp/i.test(name)) {
    const label = excerpt(args?.toolName ?? args?.name)
    if (label) input.tool = label
  }
  for (const [key, label] of [
    ['totalLines', '行数'],
    ['linesCreated', '创建行数'],
    ['linesAdded', '新增行数'],
    ['linesRemoved', '删除行数'],
    ['totalMatches', '匹配项'],
    ['totalFiles', '文件数'],
    ['fileSize', '字节数'],
    ['numMatches', '匹配数'],
    ['numFiles', '涉及文件数'],
  ]) {
    if (Number.isSafeInteger(success?.[key])) details.push(label + ' ' + success[key])
  }
  if (Object.keys(input).length) tool.input = input
  if (failed) {
    const reason = excerpt(error?.message ?? error?.error ?? error, 500)
    if (/permission denied|not permitted|access denied/i.test(reason)) details.push('权限不足')
    else if (/no such file|file not found|ENOENT/i.test(reason)) details.push('找不到文件或目录')
    else if (/timed? out|timeout/i.test(reason)) details.push('执行超时')
    else if (/cancelled|canceled|aborted/i.test(reason)) details.push('已取消')
  }
  if (details.length) tool.output = details.join('\n')
  return tool
}

module.exports = { excerpt, toolEvent }
