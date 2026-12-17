export const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
export const initialHistorySize = 75

export async function pages(api, path, { archive, history, preview, signal } = {}) {
  const result = new Map()
  const cursors = new Set()
  let limit = history ? initialHistorySize : 250
  let cursor
  for (;;) {
    const query = new URLSearchParams({ limit })
    if (archive) query.set('archived', 'true')
    if (cursor) query.set(history ? 'before' : 'cursor', cursor)
    let next
    const rows = await api(path + '?' + query, { signal, onCursor: (value) => (next = value) })
    signal?.throwIfAborted()
    for (const row of rows) result.set(history ? row.info.id : row.id, row)
    if (next) {
      if (cursors.has(next)) throw Error('服务端返回重复分页游标，请刷新')
      cursors.add(next)
      cursor = next
      limit = 250
    } else if (!cursor && rows.length === limit) {
      // Older servers have no cursor and return the last N messages.
      limit = Math.max(250, limit * 2)
    } else break
    preview?.(rows)
    preview = null
  }
  return [...result.values()]
}

// Only the selected conversation needs a snapshot. The live stream keeps
// updating the same store while earlier pages are in flight.
export function createHistory(api, d, sortMessages, update, report) {
  let pending
  function cancel() {
    pending?.controller.abort()
    pending = undefined
  }
  function event(type, p) {
    const session = p.sessionID || p.info?.sessionID || p.part?.sessionID
    if (!pending || (session && session !== pending.id)) return
    const message = p.messageID || p.info?.id || p.part?.messageID
    if (!message) return
    if (type === 'message.updated' || type === 'message.removed') pending.changed.add(message)
    const part = p.partID || p.part?.id
    if (part) {
      if (!pending.parts.has(message)) pending.parts.set(message, new Set())
      pending.parts.get(message).add(part)
    }
  }
  function load(id) {
    if (!id) return
    if (pending?.id === id) return pending.promise
    cancel()
    const job = { id, controller: new AbortController(), changed: new Set(), parts: new Map() }
    pending = job
    const { signal } = job.controller
    function apply(rows, complete) {
      if (signal.aborted) return
      // Don't truncate cached history or expose messages past a revert boundary.
      if (!complete && (d.loaded[id] || d.session.find((s) => s.id === id)?.revert?.messageID))
        return
      const messages = new Map()
      if (job.changed.size)
        for (const m of d.message[id] || []) if (job.changed.has(m.id)) messages.set(m.id, m)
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
      d.message[id] = sortMessages([...messages.values()])
      if (complete) d.loaded[id] = true
      update()
    }
    job.promise = pages(api, '/session/' + id + '/message', {
      signal,
      history: true,
      preview: (rows) => apply(rows, false),
    })
      .then((rows) => apply(rows, true))
      .catch((error) => {
        if (!signal.aborted) report(error.message)
      })
      .finally(() => {
        if (pending === job) pending = undefined
      })
    return job.promise
  }
  return { load, cancel, event }
}
