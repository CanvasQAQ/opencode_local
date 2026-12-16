const { matchApproval } = require('./rules.cjs')
const { keyOf } = require('../../renderer/permission-lock.cjs')

function scopedSessions(rows, directory, root) {
  const sessions = new Map(
    rows.filter((s) => s.directory === directory && !s.time?.archived).map((s) => [s.id, s]),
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

// Only requests seen together share this read. Every retry fetches a fresh list.
function preflight(api) {
  let snapshot
  return () => (snapshot ??= api('/permission', { signal: AbortSignal.timeout(12000) }))
}

function startApproval({
  initialCheck,
  item,
  api,
  attempts,
  directory,
  rules,
  record,
  reconcile,
  update,
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const key = keyOf(directory, item)
  if (attempts.has(key) || !matchApproval(item, rules, directory)) return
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
  const finish = (state, label) => {
    const refresh = active()
    job.done = true
    job.posting = false
    if (attempts.get(key) === job) attempts.set(key, { done: true })
    record({ id: item.id, permission: item.permission, rule: label, state })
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
        const match = matchApproval(current, rules, directory)
        if (
          !match ||
          current.permission !== item.permission ||
          JSON.stringify(current.metadata) !== JSON.stringify(item.metadata) ||
          JSON.stringify(current.tool) !== JSON.stringify(item.tool) ||
          JSON.stringify(current.patterns) !== JSON.stringify(item.patterns)
        ) {
          attempts.set(key, { failed: true })
          void reconcile()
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
        finish('已自动批准', match.label)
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
