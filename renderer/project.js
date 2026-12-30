import { applyDirectoryEvent } from '@/sync/event-reducer'
import { sortMessagesChronologically } from '@/sync/message-ordering'
import { projectCommands } from '../desktop/remote-metadata.cjs'
import { byId, createHistory, pages, clearMessages } from './history.mjs'
import { isTemporary, retryCleanup } from './consultation-api.mjs'
import { clean, remote } from './api.mjs'
import { signal as createSignal } from './signal.mjs'
import { beginSnapshot } from './snapshot.mjs'
import { createOutbox } from './outbox.mjs'
import { sessionReminders } from './session-reminders.mjs'
import { keyOf } from './permission-lock.cjs'
import { createLocalHistory } from './local-history.mjs'
import { createCliSessions } from './cli-sessions.mjs'

const initial = () => ({
  session: [],
  sessionTotal: 0,
  session_status: {},
  awaitingStatus: new Map(),
  temporary: new Set(),
  session_diff: {},
  message: {},
  part: {},
  question: {},
  permission: {},
  todo: {},
  limit: Infinity,
  agent: [],
  commands: [],
  skills: [],
  models: [],
  defaults: {},
  providerDefaults: {},
  ready: false,
  statusReady: false,
  answers: new Map(),
  interrupted: new Set(),
  live: false,
  revision: 0,
  loaded: {},
  preview: new Map(),
  cached: [],
  drafted: new Set(),
  coverage: new Map(),
  scroll: new Map(),
  visited: new Set(),
  childrenLoaded: new Set(),
  todoLoaded: new Set(),
  unread: new Set(),
  failed: new Set(),
  configReady: false,
  configRevision: 0,
})
// Only the open project mounts an editor and ordinary plugin workers. Approval
// requests, reminders and queued prompts follow the project across navigation.
export function createProject(host, directory) {
  const { desk, attempts, drafts } = host
  const d = initial()
  const view = createSignal()
  const prefix = directory + '\0'
  const current = () =>
    desk.active === host && host.ctx.directory === directory ? host.ctx.sessionID : null
  const draft = (id) => drafts[prefix + id]
  const project = {
    host,
    directory,
    expandedSessions: new Set(),
    d,
    ...view,
    current,
    report,
    update,
    connect,
    disconnect,
    refresh,
    reconcile,
    reloadConfig,
    ensureConfig,
    event,
    live,
    recoverSoon,
    evict,
    api: remote(directory),
    online: false,
    closed: false,
    errors: new Map(),
    canSend: (id) =>
      project.online &&
      d.ready &&
      d.configReady &&
      d.statusReady &&
      !project.history?.forkState(id) &&
      (!id || d.session.some((s) => s.id === id)),
    track,
    close() {
      disconnect()
      project.closed = true
      disk.clear()
      desk.drop(project)
    },
  }
  const disk = (project.disk = createLocalHistory(project))
  project.cli = createCliSessions(project)
  const outbox = (project.outbox = createOutbox(project))
  const seq = (project.seq = { list: 0, config: 0, todo: 0 })
  let snapshot,
    streaming = false
  let controller,
    frame,
    recover,
    poll,
    restoreHistory,
    configLoading = false
  function report(message, id) {
    if (project.closed) return
    if (id && message) project.errors.set(id, message)
    if (current() !== null && (!id || current() === id)) {
      host.error = message
      if (id) project.errors.delete(id)
    } else if (message && id) d.failed.add(id)
    else if (message) project.error = message
    desk.changed()
  }
  function update() {
    if (project.closed) return
    if (project.online && d.ready && d.live && attempts.size) {
      const pending = new Set(
        Object.values(d.permission)
          .flat()
          .map((item) => keyOf(directory, item)),
      )
      for (const [key, state] of attempts) {
        if ((state.done || state.failed) && key.startsWith(prefix) && !pending.has(key))
          attempts.delete(key)
      }
    }
    outbox.check()
    view.changed()
  }
  function evict(id) {
    project.history?.cancel(id)
    clearMessages(d, id)
    d.preview.delete(id)
    d.visited.delete(id)
    d.childrenLoaded.delete(id)
    d.todoLoaded.delete(id)
  }
  // Pagination can span many round trips. Start the deadline for each page
  // separately, while keeping the caller's cancellation and original route.
  function pageReader(api) {
    return (path, options) => api(path, { ...options, signal: desk.requestSignal(options.signal) })
  }
  function connect(route) {
    if (project.closed || project.online) return
    controller = new AbortController()
    project.online = true
    project.error = ''
    const api = (project.api = remote(directory, route))
    project.history = createHistory(
      pageReader(api),
      d,
      sortMessagesChronologically,
      update,
      report,
      (id, { rows, reset }) => {
        desk.touch(project, id)
        disk.mark(
          id,
          rows.map((m) => m.info.id),
          reset,
        )
      },
    )
    d.reminders = sessionReminders(d, {
      desktop: desk.desktop,
      current,
      draft,
      approval: (item) => attempts.get(keyOf(directory, item)),
      host: { d, directory, api, attempts, reconcile, update, report },
      open: (id) => {
        desk.select(host, directory, id)
        requestAnimationFrame(() => {
          if (current() !== id) return
          const card = document.querySelector('.approval-content')
          if (card) card.focus()
          else
            document
              .querySelector('.transcript article:last-child')
              ?.scrollIntoView({ block: 'end' })
        })
      },
    })
    if (current() !== null) ensureConfig()
    if (host.feed.live(directory)) live(true)
    else {
      setTimeout(() => {
        if (project.api === api && !streaming) void reconcile(false)
      }, 500)
      host.feed.include(directory)
    }
    poll = setInterval(() => {
      if (!snapshot && (!streaming || !d.ready || !d.statusReady)) void reconcile(true)
    }, 5000)
    desk.changed()
  }
  function rememberRunning() {
    for (const [id, status] of Object.entries(d.session_status)) {
      if (['busy', 'retry'].includes(status.type) && !draft(id)?.stopping) d.interrupted.add(id)
    }
  }
  function track() {
    if (!d.statusReady || project.closed) return
    const active = d.session
      .filter(
        ({ id, time }) =>
          !time?.archived &&
          (['busy', 'retry'].includes(d.session_status[id]?.type) ||
            d.awaitingStatus.has(id) ||
            d.permission[id]?.length ||
            d.question[id]?.length),
      )
      .map((s) => s.id)
    host.track(directory, active)
  }
  function disconnect(temporary = false) {
    project.cli.disconnect()
    if (temporary) rememberRunning()
    else d.interrupted.clear()
    snapshot = null
    streaming = false
    disk.flush()
    project.online = false
    project.api = remote(directory)
    controller?.abort()
    d.pauseConsultation?.()
    d.reminders?.dispose()
    delete d.reminders
    outbox.pause()
    project.history?.invalidate({ disconnected: true })
    clearInterval(poll)
    clearTimeout(recover)
    cancelAnimationFrame(frame)
    recover = frame = 0
    restoreHistory = undefined
    d.live = d.configReady = d.ready = d.statusReady = configLoading = false
    d.awaitingStatus.clear()
    d.childrenLoaded.clear()
    d.todoLoaded.clear()
    d.permission = {}
    d.question = {}
    d.session_status = {}
    update()
  }
  function live(connected) {
    if (!project.online) return
    const reconnect = connected && d.ready
    streaming = connected
    d.live = d.statusReady = false
    if (!connected) {
      snapshot = null
      rememberRunning()
      d.pauseConsultation?.()
      outbox.pause()
      project.history.invalidate()
    } else {
      if (reconnect) reloadConfig()
      void reconcile(reconnect)
    }
    update()
    desk.changed()
  }
  function reloadConfig() {
    seq.config++
    configLoading = d.configReady = false
    d.configRevision++
    d.childrenLoaded.clear()
    d.todoLoaded.clear()
    if (current() !== null) ensureConfig()
    else outbox.pause()
    update()
  }
  function ensureConfig() {
    if (!project.online || configLoading || d.configReady) return
    configLoading = true
    const { api } = project
    const { signal } = controller
    const revision = ++seq.config
    const valid = () => !signal.aborted && revision === seq.config
    const capabilities = [
      ['commands', '/command'],
      ['skills', '/skill'],
      ['agent', '/agent'],
      ['models', '/config/providers'],
      ['defaults', '/config'],
    ].map(([name, path]) =>
      api(path, { signal: desk.requestSignal(signal) })
        .catch((e) => {
          if (name === 'models' && [404, 405, 502].includes(e.status))
            return api('/provider', { signal: desk.requestSignal(signal) })
          throw e
        })
        .then((items) => {
          if (!valid()) return
          if (name === 'commands') {
            const { visible, imageLimits } = projectCommands(items)
            d.imageLimits = imageLimits
            items = visible
          }
          if (name === 'models') d.providerDefaults = items.default || {}
          d[name] =
            name === 'models'
              ? (items.providers || items.all || []).flatMap((p) =>
                  Object.entries(p.models || {}).map(([id, m]) => ({
                    ...m,
                    id: m.id || id,
                    providerID: p.id,
                    providerName: typeof p.name === 'string' ? p.name.trim() : '',
                    key: p.id + '/' + (m.id || id),
                  })),
                )
              : items
          update()
        })
        .catch((e) => {
          if (!valid()) return
          if (name === 'models' || name === 'agent') report(e.message)
          if (name === 'commands') d.imageLimits = null
          d[name] = name === 'defaults' ? {} : []
          update()
        }),
    )
    Promise.all(capabilities).then(() => {
      if (valid()) {
        configLoading = false
        d.configReady = true
        update()
      }
    })
  }

  function remove(id) {
    if (!id) return
    project.expandedSessions.delete(id)
    evict(id)
    disk.forget(id)
    d.unread.delete(id)
    d.failed.delete(id)
    d.awaitingStatus.delete(id)
    d.reminders?.stop(id)
    outbox.pause(id)
    desk.drop(project, id)
  }
  async function refresh() {
    if (!project.online) return
    const { api } = project
    const { signal } = controller
    const k = ++seq.list
    const revision = d.sessionRevision || 0
    const read = pageReader(api)
    const rows = await pages(read, '/session', { signal })
    if (signal.aborted || k !== seq.list) return
    void retryCleanup(host.id, directory, report, api)
    if (d.includeArchives) {
      try {
        const inclusive = await pages(read, '/experimental/session', { archive: true, signal })
        const seen = new Set(rows.map((s) => s.id))
        for (const s of inclusive)
          if (!seen.has(s.id) && s.time?.archived !== undefined) rows.push(s)
      } catch {
        if (!signal.aborted && !rows.some((s) => s.time?.archived))
          report('服务端未提供完整的归档列表')
      }
    }
    if (signal.aborted || k !== seq.list) return
    const sessions = new Map()
    for (const s of rows) {
      if (isTemporary(s)) d.temporary.add(s.id)
      if (
        !s.directory ||
        clean(s.directory) !== directory ||
        d.temporary.has(s.id) ||
        d.sessionDeletedRevision?.[s.id] > revision
      )
        continue
      sessions.set(s.id, s)
    }
    for (const s of d.session) {
      if (d.sessionEventRevision?.[s.id] > revision) sessions.set(s.id, s)
      const newer = sessions.get(s.id)
      if (!newer) remove(s.id)
      else if (s.revert?.messageID !== newer.revert?.messageID) {
        evict(s.id)
        disk.forget(s.id)
        recoverSoon(s.id)
      }
    }
    d.session = [...sessions.values()].sort(byId)
    d.cached = []
    for (const id of d.preview.keys())
      if (!sessions.has(id) || sessions.get(id).revert) d.preview.delete(id)
    d.sessionTotal = d.session.length
    d.ready = true
    disk.retain(true)
    desk.changed()
    update()
  }
  async function reconcile(withHistory = true) {
    if (!project.online) return
    const id = current()
    const { api, history } = project
    const { signal } = controller
    const batch = (snapshot = beginSnapshot())
    const read = async (path) => {
      try {
        return await api(path, { signal: desk.requestSignal(signal) })
      } catch (error) {
        if (path === '/question' && [404, 405].includes(error.status)) return []
        throw error
      }
    }
    try {
      const [, permission, question, session_status] = await Promise.all([
        refresh(),
        read('/permission'),
        read('/question'),
        read('/session/status'),
      ])
      if (signal.aborted || batch !== snapshot) return
      if (
        !Array.isArray(permission) ||
        !Array.isArray(question) ||
        !session_status ||
        typeof session_status !== 'object' ||
        Array.isArray(session_status)
      )
        throw Error('无法核对会话状态')
      batch.merge(d, { permission, question, session_status })
      d.live = streaming
      d.statusReady = true
      project.error = ''
      const pending = new Set(
        Object.values(d.question)
          .flat()
          .map((item) => item.id),
      )
      for (const id of d.answers.keys()) if (!pending.has(id)) d.answers.delete(id)
      for (const key of d.interrupted) {
        if (d.session_status[key]?.type === 'idle' && key !== current() && !d.failed.has(key))
          d.unread.add(key)
      }
      d.reminders?.snapshot()
      d.interrupted.clear()
      track()
    } catch (error) {
      if (signal.aborted || batch !== snapshot) return
      d.statusReady = d.live = false
      outbox.pause()
      report(error.message)
    } finally {
      if (batch === snapshot) snapshot = null
    }
    desk.changed()
    update()
    if (withHistory && id && current() === id && d.session.some((s) => s.id === id))
      await history.load(id, { force: true, reset: withHistory === 'reset' })
  }
  function recoverSoon(id) {
    if (!project.online) return
    if (id && current() === id) restoreHistory = id
    if (!recover)
      recover = setTimeout(() => {
        recover = 0
        const restore = restoreHistory
        restoreHistory = undefined
        void reconcile(!!restore && restore === current())
      }, 600)
  }
  function event(event) {
    if (!project.online) return
    const { type } = event
    const p = event.properties || {}
    const id =
      p.sessionID ||
      p.info?.sessionID ||
      p.part?.sessionID ||
      (type.startsWith('session.') && p.info?.id)
    if (type.startsWith('session.') && isTemporary(p.info)) d.temporary.add(p.info.id)
    if (d.temporary.has(id)) return
    if (p.info?.directory && clean(p.info.directory) !== directory) return
    if (type === 'server.instance.disposed' || type === 'global.disposed') {
      d.pauseConsultation?.()
      outbox.pause()
      project.history.invalidate()
      reloadConfig()
      recoverSoon(current())
    }
    const inactive = current() !== id
    // OpenCode reports a user-requested abort as a session error before idle.
    // Still reduce it, but don't cancel the follow-up we just requested.
    const awaiting = d.awaitingStatus.get(id)
    const expectedAbort =
      p.error?.name === 'MessageAbortedError' && (draft(id)?.stopping || awaiting?.afterStop)
    if (type === 'session.error' && !expectedAbort) {
      outbox.pause(id)
      if (id && inactive) d.failed.add(id)
      report(p.error?.data?.message || '服务端执行失败', id)
    }
    snapshot?.record(type, id, p)
    if (type === 'question.replied' || type === 'question.rejected') d.answers.delete(p.requestID)
    if (type === 'todo.updated') {
      if (!inactive) seq.todo++
      d.todoLoaded.add(id)
    }
    const statusEvent = ['session.status', 'session.idle', 'session.error'].includes(type)
    const wasBusy = ['busy', 'retry'].includes(d.session_status[id]?.type)
    if (statusEvent) {
      d.interrupted.delete(id)
      if (p.status?.type === 'retry') outbox.pause(id)
      if (p.status?.type === 'busy' || p.status?.type === 'retry') {
        project.history.liveSession(id)
        awaiting?.started?.()
        d.failed.delete(id)
        d.awaitingStatus.delete(id)
      } else if (!awaiting?.afterStop || (type === 'session.error' && !expectedAbort)) {
        // The old turn's final idle events can arrive after the new POST.
        d.awaitingStatus.delete(id)
      }
    }
    const message = type.startsWith('message.')
    const previous = type === 'session.updated' && d.session.find((s) => s.id === id)
    // A passive project only materializes bodies that were read here. Task
    // state, requests and completion detection do not require a full transcript.
    if (
      message &&
      !d.message[id] &&
      !project.history.loading(id) &&
      (current() === null || project.history.forkState(id))
    ) {
      if (type.endsWith('.removed')) disk.forget(id)
      d.reminders?.event(event)
      if (current() !== null) d.pluginEvent?.(event)
      return
    }
    const result = applyDirectoryEvent(d, event, { onRefresh: () => recoverSoon() })
    if (
      type === 'session.deleted' ||
      (result && type === 'session.updated' && p.info?.time?.archived)
    ) {
      remove(id)
      if (d.includeArchives) recoverSoon()
    } else if (result && type === 'session.updated' && previous) {
      if (previous.revert?.messageID !== p.info?.revert?.messageID) {
        evict(id)
        disk.forget(id)
        recoverSoon(id)
      }
    }
    if (['session.created', 'session.updated', 'session.deleted'].includes(type)) disk.retain(true)
    if (
      statusEvent ||
      type === 'session.deleted' ||
      type.startsWith('permission.') ||
      type.startsWith('question.')
    )
      track()
    d.reminders?.event(event)
    d.pluginEvent?.(event)
    if (message && (result === true || result?.changed || type.endsWith('.removed'))) {
      project.history.event(type, p)
      const mid = p.messageID || p.info?.id || p.part?.messageID
      if (type !== 'message.part.delta') disk.mark(id, [mid])
      if (id) desk.touch(project, id)
    }
    const missing = result?.materialization
    if (missing) {
      const key = missing.sessionID || id
      const page = d.coverage.get(key)
      if (page) page.stale = true
      if (key === current()) recoverSoon(key)
    }
    if (type === 'session.idle' || p.status?.type === 'idle' || type === 'session.error') {
      if (wasBusy && inactive && !draft(id)?.stopping && !d.failed.has(id)) d.unread.add(id)
      d.revision++
      // A background completion may be missing the last part. Validate just
      // its latest page on the next visit, while immediately showing hot rows.
      const page = d.coverage.get(id)
      if (inactive && page) page.dirty = true
      if (
        !draft(id)?.stopping &&
        (!inactive || !d.live || d.permission[id]?.length || d.question[id]?.length)
      )
        recoverSoon(id)
    }
    if (type === 'session.diff' || type === 'file.edited') d.revision++
    if (!message) {
      if (
        !result &&
        !statusEvent &&
        !['server.instance.disposed', 'global.disposed', 'file.edited'].includes(type) &&
        !type.startsWith('permission.') &&
        !type.startsWith('question.')
      )
        return
      if (id && !d.session.some((s) => s.id === id) && type !== 'session.deleted') recoverSoon()
      outbox.check()
      desk.changed()
    }
    // A permission can arrive while the window is not painting frames.
    if (type.startsWith('permission.')) return update()
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        update()
      })
  }
  return project
}
