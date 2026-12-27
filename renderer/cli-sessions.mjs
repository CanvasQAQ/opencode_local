import { cliEngine } from '../desktop/engines.cjs'
import { draftOf } from './outbox.mjs'
import { clearMessages } from './history.mjs'

// One controller per host + canonical directory, independent of the active
// React view. Only display rows are combined with the OpenCode catalog.
export function createCliSessions(project) {
  const { host, directory, disk } = project
  const { desk, drafts } = host
  const sessions = new Map()
  const runs = new Map()
  const removing = new Set()
  const reads = new Map()
  const prefix = directory + '\0'
  const d = {
    get session() {
      return [...sessions.values()]
    },
    message: {},
    part: {},
    loaded: {},
    session_status: {},
    coverage: new Map(),
    scroll: new Map(),
    preview: new Map(),
    unread: new Set(),
    failed: new Set(),
  }
  function restore({ sessionID: id, updated }) {
    const engine = cliEngine(id)
    if (!engine || id === engine.draft || sessions.has(id)) return
    sessions.set(id, { id, engine, title: '会话 ' + id.slice(-6), time: { updated }, linked: true })
  }
  function list(rows) {
    for (const row of rows) {
      const session = sessions.get(row.id)
      if (session && row.title && !runs.has(row.id)) {
        session.title = row.title
        if (row.updated > session.time.updated) session.time.updated = row.updated
      }
    }
  }
  function select(id) {
    d.unread.delete(id)
    d.failed.delete(id)
    if (sessions.has(id)) void read(id)
  }
  const history = { loading: (id) => reads.has(id), older: (id) => read(id, true) }
  async function read(id, older = false) {
    if (reads.has(id) || (!older && d.coverage.has(id))) return
    const token = Symbol()
    reads.set(id, token)
    const before = d.message[id]?.[0]
    const result =
      desk.cacheLimit &&
      (await disk.call({
        action: 'read',
        sessionID: id,
        before: before && { created: before.time.created, id: before.id },
      }))
    if (reads.get(id) !== token || project.closed) return
    reads.delete(id)
    const session = sessions.get(id)
    if (!session) return
    const records = (result?.rows || []).map((row) => {
      d.part[row.id] = [{ type: 'text', text: row.text }]
      return {
        id: row.id,
        role: row.role,
        agent: session.engine.label,
        sessionID: id,
        time: { created: row.created, completed: row.created },
      }
    })
    const rows = (d.message[id] ??= [])
    rows.unshift(...records)
    d.coverage.set(id, { complete: !result?.more })
    project.changed()
  }
  function evict(id) {
    if (runs.has(id)) return
    reads.delete(id)
    clearMessages(d, id)
  }
  function forget(id) {
    sessions.delete(id)
    evict(id)
    project.errors.delete(id)
    delete d.session_status[id]
    d.failed.delete(id)
    d.unread.delete(id)
    desk.drop(project, id)
  }
  function cache(session, row, text) {
    if (!desk.cacheLimit || desk.cacheBusy || !session.linked || project.closed) return
    void disk.call({
      action: 'save',
      sessionID: session.id,
      title: session.title,
      updated: session.time.updated,
      rows: [{ id: row.id, role: row.role, created: row.time.created, text: text.slice(0, 16384) }],
    })
  }
  function canSend(id) {
    return (
      project.online &&
      !project.closed &&
      !runs.has(id) &&
      !removing.has(id) &&
      (id === cliEngine(id)?.draft || (sessions.has(id) && d.coverage.has(id)))
    )
  }
  async function submit(source) {
    const engine = cliEngine(source)
    const draft = draftOf(drafts, prefix + source)
    const original = draft.text
    const text = original.trim()
    if (!engine || !text || !canSend(source)) return
    const now = Date.now()
    let id = source
    if (source === engine.draft) {
      id = engine.prefix + crypto.randomUUID()
      sessions.set(id, { id, engine, time: {}, linked: false })
      d.coverage.set(id, { complete: true })
      drafts[prefix + id] = draft
      delete drafts[prefix + source]
      host.setSession(directory, id)
    }
    const session = sessions.get(id)
    if (!session.linked) session.title = text.replace(/\s+/g, ' ').slice(0, 60)
    session.time.updated = now
    const scope = {
      id: host.id,
      directory,
      route: project.api.route,
      sessionID: id,
      runID: crypto.randomUUID(),
    }
    const user = { id: crypto.randomUUID(), role: 'user', sessionID: id, time: { created: now } }
    const reply = {
      id: crypto.randomUUID(),
      role: 'assistant',
      agent: engine.label,
      sessionID: id,
      time: { created: now + 1 },
    }
    const rows = (d.message[id] ??= [])
    rows.push(user, reply)
    d.part[user.id] = [{ type: 'text', text }]
    d.part[reply.id] = []
    const run = { scope, finish }
    runs.set(id, run)
    d.session_status[id] = { type: 'busy' }
    d.failed.delete(id)
    draft.text = ''
    disk.draft(id, original)
    if (id !== source) disk.draft(source, '')
    project.report('', id)
    desk.touch(project, id)
    notify()
    let accepted = false
    let frame
    function notify() {
      project.changed()
      desk.changed()
    }
    function receive(event) {
      if (runs.get(id) !== run || project.closed) return
      if (event.type === 'ready') {
        accepted = session.linked = true
        disk.draft(id, draft.text)
        cache(session, user, text)
        return
      }
      const parts = d.part[reply.id]
      if (event.type === 'text') {
        const last = parts.at(-1)
        if (last?.type === 'text') last.text += event.text
        else parts.push({ type: 'text', text: event.text })
      } else if (event.type === 'tool') {
        const tool = parts.find((p) => p.type === 'tool' && p.id === event.id)
        const state = { status: event.status }
        if (tool) tool.state = state
        else parts.push({ type: 'tool', id: event.id, tool: event.name, state, summaryOnly: true })
      }
      d.part[reply.id] = [...parts]
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        project.changed()
      })
    }
    function finish(result) {
      if (runs.get(id) !== run) return
      runs.delete(id)
      cancelAnimationFrame(frame)
      d.session_status[id] = { type: 'idle' }
      draft.stopping = false
      const parts = d.part[reply.id]
      const tools = parts.filter((p) => p.type === 'tool')
      if (!accepted) {
        // Failure before initialization must leave the prompt editable. Never
        // infer a resume ID from a title, a cache entry or another session.
        rows.splice(rows.indexOf(user), 2)
        delete d.part[user.id]
        delete d.part[reply.id]
        draft.text = [original, draft.text].filter(Boolean).join('\n\n')
        // A failed first launch is still a new draft. Never move focus away
        // from a different chat, or overwrite a newer draft in the same engine.
        if (id !== source && project.current() === id && !drafts[prefix + source]?.text) {
          drafts[prefix + source] = draft
          delete drafts[prefix + id]
          disk.draft(source, draft.text)
          disk.draft(id, '')
          forget(id)
          host.setSession(directory, source)
          if (!result.stopped)
            project.report(result.error || '未收到会话 ID，请核对远端状态', source)
          notify()
          return
        }
        disk.draft(id, draft.text)
        if (!result.stopped) project.report(result.error || '未收到会话 ID，请核对远端状态', id)
      } else if (result.error || result.stopped || !result.text) {
        for (const tool of tools) if (tool.state.status === 'running') tool.state.status = 'error'
        reply.error = { name: result.stopped ? '已停止' : result.error || '未收到执行结果' }
      } else {
        session.time.updated = reply.time.completed = Date.now()
        for (const tool of tools) if (tool.state.status === 'running') tool.state.status = 'ended'
        d.part[reply.id] = [...tools, { type: 'text', text: result.text }]
        cache(session, reply, result.text)
      }
      if (!result.stopped && project.current() !== id) {
        if (result.error) d.failed.add(id)
        else d.unread.add(id)
      }
      project.d.revision++
      notify()
    }
    try {
      finish(
        await desk.desktop.agent(
          { action: 'send', ...scope, text, fresh: !session.linked },
          receive,
        ),
      )
    } catch {
      finish({ error: '连接中断，请核对远端任务状态' })
    }
  }
  async function stop(id) {
    const run = runs.get(id)
    if (!run) return
    const draft = drafts[prefix + id]
    draft.stopping = true
    project.changed()
    const result = await desk.desktop
      .agent({ ...run.scope, action: 'stop' })
      .catch(() => ({ error: '停止失败，请核对远端状态' }))
    if (result?.error && runs.get(id) === run) {
      draft.stopping = false
      project.report(result.error, id)
      project.changed()
    }
  }
  function disconnect() {
    for (const run of runs.values()) run.finish({ error: '连接已断开，请核对远端任务状态' })
  }
  async function remove(id) {
    if (runs.has(id) || !sessions.has(id) || removing.has(id)) return
    removing.add(id)
    project.changed()
    const result = await desk.desktop
      .agent({
        action: 'remove',
        id: host.id,
        directory,
        route: project.api.route,
        sessionID: id,
      })
      .catch(() => ({ error: '本地会话移除失败，请重试' }))
    removing.delete(id)
    if (project.closed) return
    project.changed()
    if (result?.error) return project.report(result.error)
    forget(id)
    if (!drafts[prefix + id]?.text) delete drafts[prefix + id]
    if (host.selected(directory) === id) host.setSession(directory, '')
    desk.changed()
  }
  return {
    sessions,
    d,
    runs,
    restore,
    list,
    select,
    history,
    evict,
    canSend,
    submit,
    stop,
    disconnect,
    remove,
  }
}
