import { useEffect, useSyncExternalStore } from 'react'
import { clean } from './api.mjs'
import { byId } from './history.mjs'
import { isTemporary } from './consultation-api.mjs'

export { post, leaf, clean, remote, defaultsFor } from './api.mjs'

// UI-only work. Network subscriptions, pending approvals, draft queues and
// in-memory pages have the lifetime of a project, not of this React view.
export function useDirectory(project, sessionID) {
  useSyncExternalStore(project.subscribe, project.version)
  const { host, d, api, online, history, update, seq, disk } = project
  const exists = d.ready && d.session.some((s) => s.id === sessionID)
  const copying = history?.forkState(sessionID) === 'copying'
  useEffect(() => {
    if (online) project.ensureConfig()
  }, [project, online])
  useEffect(() => {
    if (!sessionID || copying) return
    host.desk.touch(project, sessionID)
    void disk.read(sessionID)
    if (!online || !exists) return
    if (!d.visited.has(sessionID)) {
      d.visited.add(sessionID)
      if (d.coverage.has(sessionID)) disk.snapshot(sessionID)
    }
    void history.load(sessionID)
    if (d.childrenLoaded.has(sessionID)) return
    const controller = new AbortController()
    const { signal } = controller
    api('/session/' + encodeURIComponent(sessionID) + '/children', { signal })
      .then((children) => {
        if (signal.aborted) return
        const previous = d.session.length
        for (const child of children)
          if (
            child.directory &&
            clean(child.directory) === project.directory &&
            !isTemporary(child) &&
            !d.temporary.has(child.id) &&
            !d.session.some((s) => s.id === child.id)
          )
            d.session.push(child)
        d.childrenLoaded.add(sessionID)
        if (previous !== d.session.length) {
          d.session.sort(byId)
          disk.retain(true)
          host.desk.changed()
        }
        update()
      })
      .catch(() => {})
    return () => controller.abort()
  }, [project, sessionID, online, api, exists, history, copying, d.configRevision])
  useEffect(() => {
    if (!online || !sessionID || !exists || d.todoLoaded.has(sessionID)) return
    const controller = new AbortController()
    const { signal } = controller
    const request = ++seq.todo
    api('/session/' + encodeURIComponent(sessionID) + '/todo', { signal })
      .then((items) => {
        if (signal.aborted || request !== seq.todo || !Array.isArray(items)) return
        d.todoLoaded.add(sessionID)
        d.todo[sessionID] = items
        update()
      })
      .catch(() => {})
    return () => controller.abort()
  }, [sessionID, exists, online, api, d.live, d.configRevision])
  return project
}
