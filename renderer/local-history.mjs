import { draftOf } from './outbox.mjs'
import { cliEngine } from '../desktop/engines.cjs'
import { messageParts, messageText } from './message-parts.mjs'
import { groupTurns } from './turn-activity.mjs'

// Transcripts are read-only previews, never part of the live message store.
// Only selected, human-visible text crosses IPC. No files, tool state,
// reasoning, synthetic prompts or unfinished assistant responses.
export function textRecord(d, message) {
  const parts = d.part[message.id] || []
  const user = message.role === 'user'
  // An OpenCode tool step can finish before its answer arrives. A text-only
  // record can't fold that step later. CLI replies include the whole turn.
  if (!user && (!message.time?.completed || message.finish === 'tool-calls')) return
  const visible =
    !user && message.cli
      ? groupTurns([{ m: message, parts }])[0].items[0].body
      : messageParts(parts, user, true)
  return messageText(visible, message.cli, 16384)
}

export function createLocalHistory(project) {
  const { host, d, directory } = project
  const { desk } = host
  const pending = new Map()
  const reads = new Map()
  const edits = new Map()
  const saved = new Map()
  const writing = new Map()
  let generation = 0
  let timer, draftTimer, catalogTimer
  const enabled = () => desk.cacheLimit > 0 && !desk.cacheBusy && !project.closed
  const current = () => enabled() && project.api.route && host.status.route === project.api.route
  async function call(data) {
    const revision = generation
    const route = project.api.route
    const result = await desk.desktop
      .cache({ id: host.id, directory, route, ...data })
      .catch(() => ({ error: true }))
    if (!enabled() || revision !== generation) return
    if (result?.error) {
      // A revoked route can reject a final live write during disconnect.
      // That says nothing about the availability of offline reads or drafts.
      if (['save', 'retain', 'forget'].includes(data.action) && route !== project.api.route) return
      if (!desk.cacheError) {
        desk.cacheError = '本地记录暂不可用，仍可在线使用'
        desk.changed()
      }
      return
    }
    return result
  }
  function clear() {
    generation++
    reads.clear()
    clearTimeout(timer)
    clearTimeout(draftTimer)
    clearTimeout(catalogTimer)
    saved.clear()
    edits.clear()
    writing.clear()
    catalogTimer = draftTimer = null
    timer = null
    pending.clear()
    d.preview.clear()
    d.cached = []
    project.update()
  }
  function forget(sessionID) {
    pending.delete(sessionID)
    reads.delete(sessionID)
    d.preview.delete(sessionID)
    if (current()) void call({ action: 'forget', sessionID })
  }
  async function list() {
    if (!enabled()) return
    d.loadingDrafts = true
    const [rows, drafts] = await Promise.all([call({ action: 'list' }), call({ action: 'drafts' })])
    d.loadingDrafts = false
    if (Array.isArray(drafts)) {
      for (const { id, text } of drafts) {
        // A late read must never replace something typed since startup.
        if (edits.has(id) || writing.has(id) || saved.has(id)) continue
        const draft = draftOf(host.drafts, directory + '\0' + id)
        if (draft.text) continue
        draft.text = text
        if (id) d.drafted.add(id)
        saved.set(id, text)
      }
    }
    if (Array.isArray(rows)) project.cli?.list(rows)
    if (!d.ready && Array.isArray(rows)) {
      d.cached = rows
        .filter((s) => !cliEngine(s.id))
        .map(({ id, title, updated, parentID }) => ({
          id,
          directory,
          title,
          parentID,
          time: { updated },
        }))
    }
    project.update()
    desk.changed()
  }
  // Offline text edits do not require a tunnel. Queue entries, file attachments
  // and execution options deliberately stay out of this separate table.
  function draft(sessionID, text) {
    if (sessionID && d.drafted.has(sessionID) !== !!text) {
      if (text) d.drafted.add(sessionID)
      else d.drafted.delete(sessionID)
      desk.changed()
    }
    if (!enabled()) return
    edits.set(sessionID, text)
    clearTimeout(draftTimer)
    if (!text) flushDrafts()
    else draftTimer = setTimeout(flushDrafts, 300)
  }
  function flushDrafts() {
    clearTimeout(draftTimer)
    if (!enabled()) return
    for (const [sessionID, text] of edits) {
      const token = Symbol()
      writing.set(sessionID, token)
      void call({ action: 'draft', sessionID, text }).then((result) => {
        if (writing.get(sessionID) !== token) return
        writing.delete(sessionID)
        if (result?.saved) saved.set(sessionID, text)
        else saved.delete(sessionID)
      })
    }
    edits.clear()
  }
  const isSaved = (id, text) =>
    enabled() && !edits.has(id) && !writing.has(id) && saved.get(id) === text
  async function read(sessionID, older = false) {
    const existing = d.preview.get(sessionID)
    if (
      !enabled() ||
      !sessionID ||
      (older ? !existing?.more : existing) ||
      reads.has(sessionID) ||
      d.coverage.has(sessionID) ||
      d.message[sessionID]?.length
    )
      return
    const token = Symbol()
    reads.set(sessionID, token)
    const before = existing?.rows[0]
    if (existing) {
      existing.loading = true
      project.update()
    }
    const preview = await call({
      action: 'read',
      sessionID,
      before: before && { created: before.created, id: before.id },
    })
    if (reads.get(sessionID) !== token) return
    reads.delete(sessionID)
    if (existing) existing.loading = false
    if (
      (preview?.rows?.length || (existing && preview?.rows)) &&
      d.preview.get(sessionID) === existing &&
      !d.coverage.has(sessionID) &&
      !d.message[sessionID]?.length &&
      (!d.ready || d.session.some((s) => s.id === sessionID && !s.revert))
    ) {
      d.preview.set(sessionID, {
        more: preview.more,
        rows: existing ? [...preview.rows, ...existing.rows] : preview.rows,
      })
    }
    if (existing || preview?.rows?.length) project.update()
  }
  function retain(defer = false) {
    if (!current() || !d.ready) return
    if (defer) {
      catalogTimer ??= setTimeout(retain, 350)
      return
    }
    clearTimeout(catalogTimer)
    catalogTimer = null
    const sessions = d.session
      .filter((s) => !s.time?.archived && !d.temporary.has(s.id))
      .map((s) => ({
        id: s.id,
        title: s.title,
        updated: s.time?.updated,
        parentID: s.parentID,
        reverted: !!s.revert,
      }))
    void call({ action: 'retain', sessions })
  }
  function flush() {
    flushDrafts()
    if (catalogTimer) retain()
    clearTimeout(timer)
    timer = null
    if (!current()) return pending.clear()
    for (const [sessionID, job] of pending) {
      const session = d.session.find((s) => s.id === sessionID)
      if (!session || session.revert || session.time?.archived || d.temporary.has(sessionID))
        continue
      const rows = []
      const lookup = new Map((d.message[sessionID] || []).map((m) => [m.id, m]))
      for (const id of job.ids) {
        const msg = lookup.get(id)
        if (!msg) {
          rows.push({ id })
          continue
        }
        const text = textRecord(d, msg)
        if (text === undefined) continue
        rows.push({ id, role: msg.role, created: msg.time?.created, text })
      }
      for (let index = 0; index < rows.length || (index === 0 && job.reset); index += 50)
        void call({
          action: 'save',
          sessionID,
          title: session.title,
          updated: session.time?.updated,
          reset: job.reset && index === 0,
          rows: rows.slice(index, index + 50),
        })
    }
    pending.clear()
  }
  function mark(sessionID, ids, reset = false) {
    if (!current() || !sessionID || !d.coverage.has(sessionID) || !d.visited.has(sessionID)) return
    if (reset || !pending.has(sessionID)) pending.set(sessionID, { ids: new Set(), reset })
    const job = pending.get(sessionID)
    for (const id of ids) if (id) job.ids.add(id)
    timer ??= setTimeout(flush, 250)
  }
  function snapshot(sessionID) {
    mark(
      sessionID,
      (d.message[sessionID] || []).slice(-1000).map((m) => m.id),
      true,
    )
  }
  return {
    call,
    list,
    read,
    clear,
    forget,
    mark,
    flush,
    retain,
    snapshot,
    draft,
    flushDrafts,
    isSaved,
  }
}
