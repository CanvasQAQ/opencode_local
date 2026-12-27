const standard = {
  ...require('./request.cjs'),
  matchApproval: require('./rules.cjs').matchApproval,
}
const { keyOf } = require('../../renderer/permission-lock.cjs')

function scopedSessions(rows, directory, root) {
  const clean = (path) => typeof path === 'string' && path && (path.replace(/\/+$/, '') || '/')
  const project = clean(directory)
  if (!project) return new Set()
  const sessions = new Map(
    rows.filter((s) => clean(s.directory) === project && !s.time?.archived).map((s) => [s.id, s]),
  )
  if (root === '*') return new Set(sessions.keys())
  if (!root || !sessions.has(root)) return new Set()
  const children = new Map()
  for (const s of sessions.values()) {
    if (!children.has(s.parentID)) children.set(s.parentID, [])
    children.get(s.parentID).push(s.id)
  }
  const selected = new Set([root])
  for (const id of selected) for (const child of children.get(id) || []) selected.add(child)
  return selected
}

// The event stream and pending list can serialize the same object in different key orders.
function sameJSON(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameJSON(a[key], b[key]))
  )
}

// Only requests seen together share this read. Every retry fetches a fresh list.
function preflight(api) {
  let snapshot
  return () => (snapshot ??= api('/permission', { signal: AbortSignal.timeout(12000) }))
}

function startApproval({
  initialCheck,
  item,
  parts,
  api,
  attempts,
  directory,
  rules,
  policy = standard,
  record,
  reconcile,
  update,
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const key = keyOf(directory, item)
  if (attempts.has(key) || !rules?.enabled || item.questions) return
  const { fromParts, resolveRequest, matchApproval } = policy
  // Inactive sessions may have no message history in the renderer.
  let snapshot = fromParts(item, parts)
  if (snapshot && !matchApproval(snapshot, rules, directory)) return
  const ac = new AbortController()
  const job = {
    posting: false,
    cancel() {
      ac.abort()
      if (!job.posting && !job.done && attempts.get(key) === job) attempts.delete(key)
    },
  }
  attempts.set(key, job)
  const active = () => !ac.signal.aborted && attempts.get(key) === job
  const finish = (match) => {
    const refresh = active()
    job.done = true
    job.posting = false
    if (attempts.get(key) === job) attempts.set(key, { done: true })
    record({
      id: item.id,
      permission: item.permission,
      rule: match.label,
      source: match.source,
      state: '已自动批准',
    })
    update()
    if (refresh) void reconcile()
  }
  async function run() {
    for (let n = 0; n < 3; n++) {
      if (n) await delay(500 * 2 ** (n - 1))
      if (!active()) return
      try {
        const pending =
          n === 0 && initialCheck
            ? await initialCheck()
            : await api('/permission', {
                signal: AbortSignal.any([ac.signal, AbortSignal.timeout(12000)]),
              })
        if (!active()) return
        const current = pending.find((p) => p.id === item.id && p.sessionID === item.sessionID)
        if (!current) {
          if (!n) continue
          attempts.set(key, { failed: true })
          record({ id: item.id, permission: item.permission, state: '请求已不在待审批列表' })
          void reconcile()
          return
        }
        if (
          current.questions ||
          current.permission !== item.permission ||
          !sameJSON(current.metadata, item.metadata) ||
          !sameJSON(current.tool, item.tool) ||
          !sameJSON(current.patterns, item.patterns)
        ) {
          attempts.set(key, { failed: true })
          record({ id: item.id, permission: item.permission, state: '请求已变化，需手动确认' })
          void reconcile()
          return
        }
        const request = await resolveRequest(
          current,
          api,
          AbortSignal.any([ac.signal, AbortSignal.timeout(12000)]),
        )
        if (!active()) return
        if (!request) {
          // The permission event can arrive before the running part is readable.
          if (n < 2) continue
          attempts.delete(key)
          record({ id: item.id, permission: item.permission, state: '无法确认命令原文' })
          return
        }
        if (snapshot && !sameJSON(request.metadata, snapshot.metadata)) {
          attempts.set(key, { failed: true })
          record({ id: item.id, permission: item.permission, state: '无法确认命令原文' })
          return
        }
        snapshot = request
        const match = matchApproval(request, rules, directory)
        if (!match) {
          // A background lookup can reveal a non-match. Revisit it on rule changes.
          attempts.delete(key)
          return
        }
        job.posting = true
        update()
        const ok = await api('/permission/' + encodeURIComponent(item.id) + '/reply', {
          method: 'POST',
          body: { reply: 'once' },
          signal: AbortSignal.timeout(15000),
        })
        if (ok === false) throw Object.assign(Error('服务端未接受回复'), { status: 403 })
        finish(match)
        return
      } catch (e) {
        job.posting = false
        if (!active()) {
          if (attempts.get(key) === job) attempts.delete(key)
          update()
          return
        }
        update()
        if (n < 2 && (!e.status || e.status >= 500 || [408, 429].includes(e.status))) continue
        attempts.set(key, { failed: true })
        record({ id: item.id, permission: item.permission, state: e.message })
        void reconcile()
        return
      }
    }
  }
  job.promise = run()
  return job
}
module.exports = { scopedSessions, startApproval, preflight }
