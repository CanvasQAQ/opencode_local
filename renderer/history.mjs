export const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
export const initialHistorySize = 75
const olderSize = 100

// Session indexes are small, and must include background / pending sessions.
// Message bodies, in contrast, are read one page at a time.
export async function pages(api, path, { archive, signal } = {}) {
  const result = new Map()
  const cursors = new Set()
  let limit = 250,
    cursor
  for (;;) {
    const query = new URLSearchParams({ limit })
    if (archive) query.set('archived', 'true')
    if (cursor) query.set('cursor', cursor)
    let next
    const rows = await api(path + '?' + query, { signal, onCursor: (value) => (next = value) })
    signal?.throwIfAborted()
    for (const row of rows) result.set(row.id, row)
    if (next) {
      if (cursors.has(next)) throw Error('服务端返回重复分页游标，请刷新')
      cursors.add(next)
      cursor = next
    } else if (!cursor && rows.length === limit) limit *= 2
    else break
  }
  return [...result.values()]
}

export function clearMessages(d, id) {
  for (const m of d.message[id] || []) delete d.part[m.id]
  delete d.message[id]
  delete d.loaded[id]
  d.coverage?.delete(id)
  d.scroll?.delete(id)
}

export function createHistory(api, d, sortMessages, update, report, saved = () => {}) {
  const coverage = (d.coverage ??= new Map())
  const jobs = new Map()
  const copies = new Map()
  const snapshots = new Map()

  // OpenCode publishes session.created and individual message/part updates
  // while POST /fork is still copying. The POST response identifies the copy.
  // Keep existing conversations and real in-flight turns live throughout.
  function forkState(id) {
    if (!id) return
    if (snapshots.has(id)) return snapshots.get(id)
    if (d.awaitingStatus?.has(id) || ['busy', 'retry'].includes(d.session_status?.[id]?.type))
      return
    for (const known of copies.values()) if (!known.has(id)) return 'copying'
  }

  // Another client or a new local prompt can start an unrelated session
  // before our fork returns. Keep it visible even when it goes idle.
  function liveSession(id) {
    for (const known of copies.values()) known.add(id)
  }

  async function fork(source, create) {
    if (copies.has(source)) return
    const known = new Set(d.session.map((s) => s.id))
    copies.set(source, known)
    try {
      const result = await create()
      if (copies.get(source) !== known) return
      const id = result?.id
      if (!id || typeof id !== 'string' || known.has(id)) throw Error('分叉未返回有效的新会话')
      liveSession(id)
      // A hover or early click may have started a read before the copy ended.
      cancel(id)
      coverage.delete(id)
      d.preview?.delete(id)
      snapshots.set(id, 'loading')
      return result
    } finally {
      copies.delete(source)
      update()
    }
  }

  function cancel(id) {
    if (id) snapshots.delete(id)
    for (const [key, job] of jobs) {
      if (id && key !== id) continue
      jobs.delete(key)
      job.controller.abort()
    }
  }

  function event(type, p) {
    const session = p.sessionID || p.info?.sessionID || p.part?.sessionID
    const job = jobs.get(session)
    if (!job) return
    const message = p.messageID || p.info?.id || p.part?.messageID
    if (!message) return
    if (type === 'message.updated' || type === 'message.removed') job.changed.add(message)
    const part = p.partID || p.part?.id
    if (part) {
      if (!job.parts.has(message)) job.parts.set(message, new Set())
      job.parts.get(message).add(part)
    }
  }

  function apply(job, rows, page, older, reset) {
    const { id } = job
    const previous = d.message[id] || []
    const messages = new Map()
    // Keep earlier pages when the refreshed tail overlaps them. A gap after
    // reconnect or a change to the revert boundary requires a new cursor.
    const first = new Set(rows.map((r) => r.info.id))
    const overlap = previous.findIndex((m) => first.has(m.id))
    const keep = !older && !reset && !page.complete && overlap > 0
    if (older || keep) {
      for (const m of older ? previous : previous.slice(0, overlap)) messages.set(m.id, m)
      if (keep) page = coverage.get(id) || page
    }
    // An HTTP response can predate a live edit, removal, or streaming delta.
    for (const m of previous) if (job.changed.has(m.id)) messages.set(m.id, m)
    for (const { info, parts } of rows) {
      const key = info.id
      if (!job.changed.has(key)) messages.set(key, info)
      else if (!messages.has(key)) continue
      const touched = job.parts.get(key)
      if (!touched) d.part[key] = parts.sort(byId)
      else {
        const live = (d.part[key] || []).filter((p) => touched.has(p.id))
        d.part[key] = parts
          .filter((p) => !touched.has(p.id))
          .concat(live)
          .sort(byId)
      }
    }
    for (const m of previous) if (!messages.has(m.id)) delete d.part[m.id]
    d.message[id] = sortMessages([...messages.values()])
    d.loaded[id] = page.complete
    coverage.set(id, { ...page, stale: false, dirty: false })
    snapshots.delete(id)
    d.preview?.delete(id)
    saved(id, { reset: !older && !keep, rows })
    update()
  }

  async function fetchPage(job, previous) {
    const { signal } = job.controller
    const limit = !previous
      ? initialHistorySize
      : previous.cursor
        ? olderSize
        : previous.limit + olderSize
    const query = new URLSearchParams({ limit })
    if (previous?.cursor) query.set('before', previous.cursor)
    let cursor
    const rows = await api('/session/' + encodeURIComponent(job.id) + '/message?' + query, {
      signal,
      onCursor: (value) => {
        cursor = value
      },
    })
    signal.throwIfAborted()
    if (
      !Array.isArray(rows) ||
      rows.some(
        ({ info, parts }) =>
          !info?.id || (info.sessionID && info.sessionID !== job.id) || !Array.isArray(parts),
      )
    )
      throw Error('服务端返回了无效的会话记录')
    const visited = new Set(previous?.visited)
    if (cursor && visited.has(cursor)) throw Error('服务端返回重复分页游标，请刷新')
    if (cursor) visited.add(cursor)
    // Without a cursor, older servers return the last N messages. Grow N
    // only on demand, and never infer a missing page after a cursor chain ends.
    const complete = !cursor && (!!previous?.cursor || rows.length !== limit)
    return { rows, page: { cursor, limit, visited, complete } }
  }

  async function run(job, older, reset) {
    const { id } = job
    const old = coverage.get(id)
    const boundary = () => d.session.find((s) => s.id === id)?.revert?.messageID
    const marker = boundary()
    let { rows, page } = await fetchPage(job, older ? old : null)
    // messagesBefore() expects a materialized revert marker. Do not expose
    // any post-revert preview while locating that marker in older pages.
    if (!older && marker) {
      const all = new Map(rows.map((r) => [r.info.id, r]))
      while (!page.complete && !all.has(marker)) {
        const earlier = await fetchPage(job, page)
        page = earlier.page
        for (const r of earlier.rows) all.set(r.info.id, r)
      }
      rows = [...all.values()]
      reset = true
    }
    job.controller.signal.throwIfAborted()
    if (marker !== boundary()) {
      if (old) old.stale = true
      job.refresh = true
      return
    }
    apply(job, rows, page, older, reset)
  }

  function load(id, { force = false, older = false, reset = false, prefetch = false } = {}) {
    if (!id || forkState(id) === 'copying') return
    const old = coverage.get(id)
    const pending = jobs.get(id)
    if (pending) {
      if (!prefetch) pending.prefetch = false
      if (force && (pending.older || reset)) pending.refresh = true
      return pending.promise
    }
    if (older && (!old || old.complete)) return
    if (!older && !force && old && !old.stale && !old.dirty) return
    const job = {
      id,
      older,
      prefetch,
      changed: new Set(),
      parts: new Map(),
      controller: new AbortController(),
    }
    jobs.set(id, job)
    if (snapshots.has(id)) snapshots.set(id, 'loading')
    job.promise = run(job, older, reset || old?.stale || snapshots.has(id))
      .catch((error) => {
        if (job.controller.signal.aborted) return
        if (snapshots.has(id)) snapshots.set(id, 'failed')
        if (!job.prefetch) report(error.message, id)
      })
      .finally(() => {
        if (jobs.get(id) !== job) return
        jobs.delete(id)
        update()
        if (job.refresh) return load(id, { force: true, reset: true })
      })
    update()
    return job.promise
  }
  function invalidate({ disconnected = false } = {}) {
    cancel()
    if (disconnected) {
      copies.clear()
      snapshots.clear()
    }
    for (const page of coverage.values()) page.stale = true
  }
  return {
    fork,
    forkState,
    liveSession,
    load,
    cancel,
    event,
    invalidate,
    loading: (id) => jobs.has(id),
    older: (id) => load(id, { older: true }),
  }
}
