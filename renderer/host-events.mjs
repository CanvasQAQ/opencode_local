import { clean } from './api.mjs'

// Events for unrelated folders may be visible to this server as well. Only
// route to a saved, verified project, never to whichever editor has focus.
export function routeEvent(projects, packet, directory = '') {
  const event = packet?.payload || packet
  if (
    typeof event?.type !== 'string' ||
    event.type === 'server.connected' ||
    event.type === 'server.heartbeat'
  )
    return
  const p = event.properties || {}
  if (event.type === 'global.disposed') {
    for (const project of projects.values()) project.event(event)
    return
  }
  const dir = directory || packet.directory || p.info?.directory
  if (dir && dir !== 'global') {
    const project = projects.get(clean(dir))
    if (project && (!p.info?.directory || clean(p.info.directory) === project.directory))
      project.event(event)
    return
  }
  const id =
    p.sessionID ||
    p.info?.sessionID ||
    p.part?.sessionID ||
    (event.type.startsWith('session.') && p.info?.id)
  if (!id) return
  const known = [...projects.values()].filter((project) =>
    project.d.session.some((s) => s.id === id),
  )
  if (known.length === 1) known[0].event(event)
  else if (!event.type.startsWith('message.'))
    for (const project of projects.values()) project.recoverSoon()
}

export function hostEvents(host, route) {
  let local = false,
    closed = false
  const { projects, desk } = host
  const watches = new Map()
  function each(directory, fn) {
    if (directory) {
      const project = projects.get(directory)
      if (project) fn(project)
    } else for (const project of projects.values()) fn(project)
  }
  function stop(directory) {
    const current = watches.get(directory)
    if (!current) return
    clearTimeout(current.timer)
    watches.delete(directory)
    void desk.desktop.watch({ id: host.id, route, directory }).catch(() => {})
  }
  function subscribe(directory, attempt = 0) {
    if (closed) return
    const subscription = crypto.randomUUID()
    const entry = { subscription, live: false, attempt, directory }
    watches.set(directory, entry)
    void desk.desktop
      .watch({ id: host.id, route, directory, subscription })
      .then((result) => {
        if (result?.error) receive({ subscription, kind: 'error' })
      })
      .catch(() => receive({ subscription, kind: 'error' }))
  }
  function receive({ kind, subscription, raw }) {
    if (closed) return
    const entry = [...watches.values()].find((item) => item.subscription === subscription)
    if (!entry) return
    const { directory } = entry
    if (kind === 'open') {
      entry.live = true
      entry.attempt = 0
      each(directory, (p) => p.live(true))
    } else if (kind === 'data') {
      try {
        routeEvent(projects, JSON.parse(raw), directory)
      } catch {
        each(directory, (p) => p.recoverSoon(p.current()))
      }
    } else if (kind === 'unsupported' && !directory) {
      local = true
      watches.delete('')
      for (const p of projects.values()) if (p.online) subscribe(p.directory)
    } else {
      entry.live = false
      each(directory, (p) => p.live(false))
      entry.timer = setTimeout(
        () => subscribe(directory, entry.attempt + 1),
        Math.min(1000 * 2 ** entry.attempt, 15000),
      )
    }
  }
  subscribe('')
  return {
    route,
    receive,
    live: (directory) => !!watches.get(local ? directory : '')?.live,
    include: (directory) => {
      if (local && !watches.has(directory)) subscribe(directory)
    },
    remove: (directory) => {
      if (local) stop(directory)
    },
    close() {
      closed = true
      for (const key of watches.keys()) stop(key)
    },
  }
}
