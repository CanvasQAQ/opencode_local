import { cliEngine } from '../desktop/engines.cjs'
import { draftOf, hasUnsentWork } from './outbox.mjs'
import { clearMessages } from './history.mjs'
import { createCliTurn } from './cli-turn.mjs'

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
    todo: {},
    catalog: null,
    coverage: new Map(),
    scroll: new Map(),
    preview: new Map(),
    unread: new Set(),
    failed: new Set(),
  }
  function setCatalog(engine, catalog) {
    // Discovery can finish after a model was picked or a new chat was sent.
    // Only seed untouched new drafts, including when reusing a cached catalog.
    const draft = drafts[prefix + engine.draft]
    const previous = draft?.model
    if (engine.value === 'cursor' && draft && !draft.modelChosen) {
      const auto =
        catalog.model !== false &&
        !catalog.unavailable &&
        catalog.models?.some((m) => m.key === 'auto')
      draft.model = auto ? 'auto' : ''
    }
    if (d.catalog === catalog && draft?.model === previous) return
    d.catalog = catalog
    project.changed()
  }
  async function loadModels(sessionID, refresh = false) {
    const engine = cliEngine(sessionID)
    const route = project.api.route
    if (!engine || !project.online || !route) return
    const prior = d.catalog
    const same = prior?.route === route && prior.engine === engine.value
    if (same && (prior.loading || (!refresh && prior.expires > Date.now())))
      return setCatalog(engine, prior)
    const request = { ...(same && prior), route, engine: engine.value, loading: true }
    setCatalog(engine, request)
    const result = await desk.desktop
      .agent({
        action: 'models',
        id: host.id,
        directory,
        sessionID,
        route,
        refresh,
      })
      .catch(() => null)
    if (project.closed || d.catalog !== request || project.api.route !== route) return
    const models = result?.models || []
    setCatalog(engine, {
      route,
      engine: engine.value,
      models: models.length ? models : request.models || [],
      unavailable: !models.length,
      issue: result?.issue,
      modes: result?.modes,
      model: result?.model,
      expires: Date.now() + (models.length ? 300000 : 15000),
    })
  }
  function restore({ sessionID: id, updated, model, mode }) {
    const engine = cliEngine(id)
    if (!engine || id === engine.draft || sessions.has(id)) return
    sessions.set(id, { id, engine, title: '会话 ' + id.slice(-6), time: { updated }, linked: true })
    if (model || mode) {
      const draft = draftOf(drafts, prefix + id)
      draft.model = model || ''
      draft.agent = mode || 'agent'
    }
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
    project.d.reminders?.stop(id)
    sessions.delete(id)
    evict(id)
    project.errors.delete(id)
    delete d.session_status[id]
    delete d.todo[id]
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
      rows: row
        ? [{ id: row.id, role: row.role, created: row.time.created, text: text.slice(0, 16384) }]
        : [],
    })
  }
  function rename(id, name) {
    const session = sessions.get(id)
    if (!session || removing.has(id) || !name?.trim()) return false
    session.title = name.trim().slice(0, 512)
    // An empty batch updates only the existing cache entry. Do not put
    // conversation titles into the persistent native-ID bookmarks.
    cache(session)
    project.changed()
    desk.changed()
    return true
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
  // A print-mode process cannot be steered mid-turn. Queue a snapshot of
  // the next prompt with its own settings. Never send on a different route,
  // on returning to a project, or automatically after an uncertain outcome.
  async function submit(source, { enqueue, queued, custom, resumeQueue } = {}) {
    const engine = cliEngine(source)
    const draft = draftOf(drafts, prefix + source)
    if (
      !engine ||
      !project.online ||
      project.closed ||
      draft.stopping ||
      project.current() !== source
    )
      return
    if (resumeQueue) {
      if (!draft.queue.length || !canSend(source)) return
      draft.paused = false
      queued = draft.queue[0]
    }
    const original = queued?.text ?? custom?.text ?? draft.text
    const job = queued ||
      custom || { text: original.trim(), agent: draft.agent, model: draft.model }
    if (!queued && !custom) {
      const command = job.text.match(/^\/([a-z]+)(?:\s+([\s\S]*))?$/)
      if (command && engine.modes.some((mode) => mode.value === command[1])) {
        if (command[1] !== 'agent' && d.catalog?.modes === false)
          return project.report('当前 CLI 不支持该模式，请移除模式命令或更新 CLI', source)
        job.agent = draft.agent = command[1]
        job.text = command[2] || ''
        if (!job.text) {
          draft.text = ''
          disk.draft(source, '')
          project.changed()
          return
        }
      }
    }
    const text = job.text.trim()
    if (!text) return
    if (!queued && (runs.has(source) || (enqueue && draft.queue.length))) {
      draft.queue.push(job)
      if (!custom) {
        draft.text = ''
        disk.draft(source, '')
      }
      project.changed()
      return
    }
    if (!canSend(source)) return project.report('正在恢复会话，草稿已保留', source)
    if (queued) {
      if (draft.queue[0] !== queued || draft.paused) return
      draft.queue.shift()
    }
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
    const options = { mode: job.agent || 'agent', model: job.model || '' }
    const turn = createCliTurn(options, now)
    const reply = {
      id: crypto.randomUUID(),
      role: 'assistant',
      agent: engine.label,
      cli: turn.info,
      sessionID: id,
      time: { created: now + 1 },
    }
    const rows = (d.message[id] ??= [])
    rows.push(user, reply)
    d.part[user.id] = [{ type: 'text', text }]
    d.part[reply.id] = []
    const run = { scope, finish, turn }
    project.d.reminders?.stop(id)
    runs.set(id, run)
    delete d.todo[id]
    d.session_status[id] = { type: 'busy' }
    d.failed.delete(id)
    if (!queued && !custom) {
      draft.text = ''
      disk.draft(id, original)
    }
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
      turn.receive(event)
      if (event.type === 'ready') {
        accepted = session.linked = true
        disk.draft(id, draft.text)
        cache(session, user, text)
      }
      if (event.todos) d.todo[id] = event.todos
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        d.part[reply.id] = [...turn.parts]
        project.changed()
      })
    }
    function finish(result) {
      if (runs.get(id) !== run) return
      runs.delete(id)
      cancelAnimationFrame(frame)
      d.session_status[id] = { type: 'idle' }
      const success = accepted && result.text && !result.error && !result.stopped
      const proceed =
        success &&
        !draft.stopping &&
        project.current() === id &&
        project.online &&
        project.api.route === scope.route &&
        !project.closed
      if (!accepted && queued) draft.queue.unshift(queued)
      if (!proceed) draft.paused = draft.queue.length > 0
      draft.stopping = false
      turn.finish(result.text, result.stopped)
      d.part[reply.id] = [...turn.parts]
      if (!accepted) {
        // Failure before initialization must leave the prompt editable. Never
        // infer a resume ID from a title, a cache entry or another session.
        rows.splice(rows.indexOf(user), 2)
        delete d.part[user.id]
        delete d.part[reply.id]
        if (!queued && !custom) draft.text = [original, draft.text].filter(Boolean).join('\n\n')
        // A failed first launch is still a new draft. Never move focus away
        // from a different chat, or overwrite a newer draft in the same engine.
        const newer = drafts[prefix + source]
        if (id !== source && project.current() === id && (!newer || !hasUnsentWork(newer))) {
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
        reply.error = { name: result.stopped ? '已停止' : result.error || '未收到执行结果' }
      } else {
        session.time.updated = reply.time.completed = Date.now()
        // A reloaded CLI conversation has no tool boundaries. Save the
        // confirmed answer so progress notes won't reappear as its preface.
        cache(session, reply, result.text)
        project.d.reminders?.completeLocal(id)
      }
      if (!result.stopped && project.current() !== id) {
        if (result.error) d.failed.add(id)
        else d.unread.add(id)
      }
      project.d.revision++
      notify()
      if (proceed && draft.queue.length && !draft.paused)
        void submit(id, { queued: draft.queue[0] })
    }
    try {
      finish(
        await desk.desktop.agent(
          { action: 'send', ...scope, ...options, text, fresh: !session.linked },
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
    draft.paused = draft.queue.length > 0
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
    d.catalog = null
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
    loadModels,
    rename,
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
