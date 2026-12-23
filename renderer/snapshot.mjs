import { byId } from './history.mjs'

// HTTP and SSE run concurrently. Overlay only the keys that actually changed
// since the snapshot began. A busy session must not hide a different session's
// pending request, nor may an old list resurrect a request that was answered.
export function beginSnapshot() {
  const statuses = new Set()
  const changes = { permission: new Map(), question: new Map() }
  function record(type, id, props) {
    if (!id) return
    if (['session.status', 'session.idle', 'session.error'].includes(type)) statuses.add(id)
    const group = changes[type.split('.')[0]]
    const request = props.requestID || props.id
    if (group instanceof Map && request) {
      if (!group.has(id)) group.set(id, new Set())
      group.get(id).add(request)
    }
  }
  function merge(d, { session_status, permission, question }) {
    const next = Object.create(null)
    for (const { id } of d.session) {
      next[id] = statuses.has(id) ? d.session_status[id] : session_status[id] || { type: 'idle' }
    }
    d.session_status = next
    for (const [key, items] of Object.entries({ permission, question })) {
      const fresh = Object.create(null)
      const touched = changes[key]
      for (const request of items) {
        const id = request.sessionID
        if (next[id] && !touched.get(id)?.has(request.id)) (fresh[id] ??= []).push(request)
      }
      for (const [id, ids] of touched)
        if (next[id]) {
          for (const request of d[key][id] || [])
            if (ids.has(request.id)) (fresh[id] ??= []).push(request)
        }
      for (const list of Object.values(fresh)) list.sort(byId)
      d[key] = fresh
    }
  }
  return { record, merge }
}
