import { parsePath } from './chat-paths.mjs'
import { messageParts } from './message-parts.mjs'

const bodyTypes = new Set(['file', 'agent', 'subtask', 'compaction', 'retry'])
const isText = (p) => p?.type === 'text' && p.text?.trim()
const changes = /^(?:(?:multi)?edit|write|delete|replace|(?:apply_?)?patch)(?:_?file)?$/i

// The sync reducer replaces the parts array on edits. CLI deltas can mutate
// individual parts, so only memoize settled messages, never a streaming view.
function project({ m, parts }, complete, cache) {
  const saved = complete && cache?.get(parts)
  if (saved?.m === m) return saved
  const user = m.role === 'user'
  const visible = messageParts(parts, user, complete)
  const activity = []
  const body = []
  for (const part of visible) {
    if (!user && part.type === 'tool') {
      activity.push(part)
      // Deliverables remain in the conversation even when the tool is folded.
      const files = part.state?.attachments
      if (Array.isArray(files))
        for (const file of files)
          if (file?.url || file?.source?.path) body.push({ ...file, type: 'file' })
    } else if (!user && part.type === 'reasoning') {
      if (part.text?.trim()) activity.push(part)
    } else if (bodyTypes.has(part.type) || isText(part)) {
      body.push(part)
    }
  }
  const item = { m, parts, complete, visible, activity, body }
  if (complete) cache?.set(parts, item)
  return item
}

// Only move progress prose once a separate answer is known. Work on a new
// view so removing the answer (e.g. after revert) can reveal the text again.
function foldProgress(items) {
  const last = items.at(-1)
  if (!last.complete || !last.body.some(isText) || items.some((item) => item.m.error)) return
  if (last.m.cli) {
    if (last.m.cli.includesEarlierText) return
    const end = last.visible.findLastIndex((part) => part.type === 'tool')
    if (last.m.time?.completed && end > 0 && last.visible.slice(end + 1).some(isText))
      items[0] = foldText(last, end)
  } else if (last.m.finish === 'stop') {
    for (const [index, item] of items.entries()) {
      if (item.m.finish === 'tool-calls' && item.body.some(isText))
        items[index] = foldText(item, item.visible.length)
    }
  }
}

function foldText(item, end) {
  const notes = new Set(item.visible.slice(0, end).filter(isText))
  const details = new Set(item.activity)
  return {
    ...item,
    activity: item.visible.filter((p) => details.has(p) || notes.has(p)),
    body: item.body.filter((p) => !notes.has(p)),
  }
}

function continues(previous, m) {
  const before = previous?.m
  if (before?.role !== 'assistant' || m.role !== 'assistant') return false
  if (before.sessionID !== m.sessionID || before.cli || m.cli) return false
  if (before.parentID || m.parentID) return before.parentID === m.parentID
  // Without a parent ID, only join unambiguous intermediate steps.
  return (
    !before.error &&
    (before.finish === 'tool-calls' ||
      (!before.finish && previous.activity.length > 0 && !previous.body.length))
  )
}

export function groupTurns(rows, cache) {
  const turns = []
  const keys = new Set()
  for (const [index, row] of rows.entries()) {
    const { m } = row
    const last = index === rows.length - 1
    const complete = !last || m.role === 'user' || !!(row.complete || m.error || m.time?.completed)
    const item = project(row, complete, cache)
    let turn = turns.at(-1)
    if (!continues(turn?.items.at(-1), m)) {
      // Keep the key stable when history loads older steps of this turn.
      const parent = m.role === 'assistant' && m.parentID && 'turn:' + m.parentID
      const key = parent && !keys.has(parent) ? parent : m.id
      keys.add(key)
      turn = { key, items: [] }
      turns.push(turn)
    }
    turn.items.push(item)
    turn.last = last
    turn.live = !complete
  }
  for (const turn of turns) {
    turn.hasActivity = turn.items.some((item) => item.activity.length)
    if (turn.hasActivity) foldProgress(turn.items)
  }
  return turns
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return seconds + ' 秒'
  return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒'
}

// Never use a server title or an unknown tool name as a progress label.
// Both can contain the full command, search text or a private path.
function toolLabel(name) {
  if (/todo/i.test(name)) return '正在更新任务'
  if (/^(read|ls|list|view)/i.test(name)) return '正在读取文件'
  if (changes.test(name)) return '正在修改文件'
  if (/grep|glob|search|find|^rg$/i.test(name)) return '正在搜索'
  if (/^create_?plan$/i.test(name)) return '正在制定计划'
  if (/^(task|subagent)$/i.test(name)) return '正在处理子任务'
  if (/^(shell|bash|terminal|runTerminalCommand|run_terminal_cmd|exec)$/i.test(name))
    return '正在执行命令'
  return '正在调用工具'
}

function currentAction(last, tool) {
  if (tool) return toolLabel(tool.tool)
  if (last.complete) return '正在处理'
  const part = last.visible.at(-1)
  if (isText(part)) return '正在生成回复'
  if (part?.type === 'reasoning' && !part.closed && !part.time?.end) return '正在思考'
  if (part?.type === 'tool' && part.state?.status === 'pending') return '等待执行'
  return '正在处理'
}

function collectChanges(paths, part, cwd) {
  const { metadata, input } = part.state
  const path = (value) => parsePath(value, cwd || '/', 'link')?.absolute
  const file = (entry) =>
    entry?.filePath ?? entry?.path ?? entry?.file_path ?? entry?.file ?? entry?.relativePath
  const entries =
    Array.isArray(metadata?.files) && metadata.files.length
      ? metadata.files
      : [metadata?.filediff ?? input]
  for (const entry of entries) {
    const original = path(file(entry) ?? (entries.length === 1 ? file(input) : undefined))
    const moved = path(entry?.movePath)
    if (moved) paths.delete(original)
    if (moved || original) paths.add(moved || original)
  }
}

// A completed OpenCode tool step can be followed by another assistant message.
// A final answer, on the other hand, can arrive before the session goes idle.
function canContinue(m, complete = !!m?.time?.completed) {
  return (
    m?.role === 'assistant' &&
    !m.error &&
    m.finish !== 'stop' &&
    (!complete || m.finish === 'tool-calls')
  )
}

// Decide once which surface owns progress. Waiting still belongs to the same
// turn but must not animate, even when a tool's last event says "running".
export function responseProgress(last, { busy, submitting, stopping, retry, waiting, task }) {
  if (!busy && !waiting) return null
  if (submitting && !waiting && !stopping) return { target: 'session', label: '正在发送' }
  const active = canContinue(last)
  if (waiting && !stopping) return active ? { target: 'turn', waiting: true, label: waiting } : null
  const label = stopping ? '正在停止' : retry ? '服务端正在重试' : ''
  if (active) return { target: 'turn', label }
  if (label) return { target: 'session', label }
  if (last?.error) return null
  if (task) return { target: 'task' }
  if (last?.role === 'assistant') return null
  return { target: 'session', label: '正在处理' }
}

export function isStopped(m) {
  return m.error?.name === 'MessageAbortedError' || m.error?.name === '已停止'
}

export function toolStatus(status, item, progress) {
  if (status !== 'running' && status !== 'pending') return status
  if (isStopped(item.m)) return 'stopped'
  if (item.complete) return 'ended'
  if (!progress) return 'unknown'
  return progress.waiting ? 'pending' : status
}

export function turnSummary(turn, now = Date.now(), running = turn.live) {
  if (!turn.hasActivity) return null
  const { items } = turn
  const first = items[0].m
  const last = items.at(-1)
  const { m } = last
  const live = running && turn.last && canContinue(m, last.complete)
  let count = 0,
    failed = 0,
    parallel = 0,
    thinking = 0
  let stopped = isStopped(m)
  let tool
  const paths = new Set()
  for (const item of items) {
    for (const part of item.activity) {
      if (part.type === 'text') continue
      if (part.type === 'reasoning') {
        const duration = part.time?.end - part.time?.start
        if (duration > 0) thinking += duration
        continue
      }
      count++
      const status = part.state?.status
      if (status === 'error') failed++
      if (status === 'stopped') stopped = true
      if (status === 'completed' && changes.test(part.tool))
        collectChanges(paths, part, item.m.path?.cwd)
      if (live && item === last && !item.complete && status === 'running') {
        parallel++
        tool = part
      }
    }
  }
  const start = first.cli?.started ?? first.time?.created
  const elapsed = live ? now - start : (m.cli?.duration ?? m.time?.completed - start)
  const ms = live || count ? elapsed : thinking
  return {
    label: live ? currentAction(last, tool) : count ? '执行过程' : '已思考',
    count,
    failed,
    stopped,
    parallel,
    live,
    changedFiles: paths.size,
    duration: live || ms >= 1000 ? formatDuration(ms) : '',
  }
}
