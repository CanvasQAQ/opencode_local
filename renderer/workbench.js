import { clean, remote } from './api.mjs'
import { createProject } from './project'
import { hostEvents } from './host-events.mjs'
import { signal } from './signal.mjs'
import { hasUnsentWork } from './outbox.mjs'
import { cliEngine } from '../desktop/engines.cjs'
import { waitSeconds } from '../desktop/connection-timeout.cjs'

export function canonicalPath(info) {
  const value = info?.directory
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    /[\x00-\x1f\x7f]/.test(value) ||
    value.split('/').some((part) => part === '.' || part === '..')
  )
    throw Error('服务端未返回有效的项目路径')
  return clean(value)
}

function createHost(desk, profile) {
  const { desktop } = desk
  const projects = new Map()
  const selections = new Map(profile.workspace.selections)
  const activity = new Map(profile.pending)
  let validation
  const host = {
    desk,
    id: profile.id,
    profile,
    projects,
    ctx: profile.workspace,
    drafts: Object.create(null),
    attempts: new Map(),
    selected: (dir) => selections.get(dir) || '',
    setSession,
    pending,
    patch,
    remove,
    add,
    verify,
    statusChanged,
    close,
    disconnect,
    track,
    activity,
    error: '',
    status: {
      phase: profile.stopped ? 'stopped' : 'idle',
      ...(profile.stopPending && {
        error: '上次停止结果未确认，已暂停自动启动。请先检查服务状态。',
      }),
    },
  }
  function track(dir, ids) {
    const old = activity.get(dir) || []
    if (ids.length === old.length && ids.every((id, i) => old[i] === id)) return
    if (ids.length) activity.set(dir, ids)
    else activity.delete(dir)
    void desk.preference('pending', [...activity], host.id)
  }
  if (host.ctx.directory) selections.set(host.ctx.directory, host.ctx.sessionID)
  function ensure(directory) {
    if (!projects.has(directory)) {
      const p = createProject(host, directory)
      projects.set(directory, p)
      p.d.interrupted = new Set(activity.get(directory))
    }
    return projects.get(directory)
  }
  for (const path of host.ctx.projects) ensure(path)
  function patch(values, focus = false) {
    if (values.directory && values.sessionID !== undefined)
      selections.set(values.directory, values.sessionID)
    host.ctx = {
      ...host.ctx,
      ...values,
      selections: [...selections].filter(
        ([dir, id]) => id && dir !== (values.directory ?? host.ctx.directory),
      ),
    }
    if (values.projects) desk.layout()
    desk.changed()
    return desktop.workspace({ ...host.ctx, id: host.id, focus }).then((r) => {
      if (r?.error) {
        host.error = r.error
        desk.changed()
      }
    })
  }
  function setSession(directory, id) {
    selections.set(directory, id)
    patch(host.ctx.directory === directory ? { sessionID: id } : {})
  }
  function add(path, sessionID = host.selected(path)) {
    const project = ensure(path)
    const paths = [...new Set([...host.ctx.projects, path])]
    patch({ projects: paths, directory: path, sessionID }, true)
    project.connect(host.status.route)
    desk.select(host, path, sessionID)
  }
  function pending(path, exiting = false) {
    for (const [key, draft] of Object.entries(host.drafts)) {
      if (path && !key.startsWith(path + '\0')) continue
      if (!hasUnsentWork(draft)) continue
      const [dir, sid] = key.split('\0')
      if (
        !exiting ||
        !projects.get(dir)?.disk.isSaved(sid, draft.text) ||
        hasUnsentWork({ ...draft, text: '' })
      )
        return true
    }
    for (const project of projects.values())
      if (!path || project.directory === path) {
        for (const { answers, other } of project.d.answers.values())
          if (Object.values(answers).some((a) => a.length) || Object.values(other).some(Boolean))
            return true
      }
    return false
  }
  function remove(path) {
    const extra =
      (projects.get(path)?.cli.runs.size ? '正在运行的命令行会话将中断。' : '') +
      (pending(path) ? '此项目的未发送内容将被丢弃。' : '')
    if (!confirm(extra + '从列表移除 ' + path + '？将清除本地记录和草稿，远程文件和会话将保留。'))
      return
    const remaining = host.ctx.projects.filter((x) => x !== path)
    host.feed?.remove(path)
    projects.get(path)?.close()
    projects.delete(path)
    for (const key of Object.keys(host.drafts))
      if (key.startsWith(path + '\0')) delete host.drafts[key]
    for (const key of host.attempts.keys())
      if (key.startsWith(path + '\0')) {
        host.attempts.get(key).cancel?.()
        host.attempts.delete(key)
      }
    selections.delete(path)
    activity.delete(path)
    const directory = remaining[0] || ''
    patch({
      projects: remaining,
      ...(host.ctx.directory === path ? { directory, sessionID: host.selected(directory) } : {}),
    })
    if (desk.active === host && !directory) desk.fallback()
    desk.changed()
  }
  async function verify(path) {
    const project = projects.get(path)
    if (!project || project.online || project.verifying || !host.status.route) return
    const { signal } = validation
    const route = host.status.route
    project.verifying = true
    try {
      const resolved = canonicalPath(
        await remote(path, route)('/path', {
          signal: desk.requestSignal(signal),
        }),
      )
      if (signal.aborted || project.closed) return
      if (path !== resolved) {
        await Promise.all([project.restoring, projects.get(resolved)?.restoring])
        if (signal.aborted || project.closed) return
        const active = host.ctx.directory === path
        for (const [key, item] of Object.entries(host.drafts)) {
          if (!key.startsWith(path + '\0')) continue
          const to = resolved + key.slice(path.length)
          const target = host.drafts[to]
          if (target && hasUnsentWork(target)) {
            target.text = [target.text, item.text].filter(Boolean).join('\n\n')
            target.files = [...target.files, ...item.files]
            if (item.queue.length) {
              target.queue.push(...item.queue)
              target.paused = true
            }
          } else host.drafts[to] = item
          delete host.drafts[key]
        }
        if (active || !selections.has(resolved)) selections.set(resolved, host.selected(path))
        selections.delete(path)
        activity.delete(path)
        project.close()
        projects.delete(path)
        ensure(resolved)
        await patch({
          projects: [...new Set(host.ctx.projects.map((p) => (p === path ? resolved : p)))],
          ...(active ? { directory: resolved } : {}),
        })
        if (signal.aborted) return
        const next = projects.get(resolved)
        if (!next) return
        for (const [key, item] of Object.entries(host.drafts)) {
          if (key.startsWith(resolved + '\0') && item.text)
            next.disk.draft(key.slice(resolved.length + 1), item.text)
        }
        desk.changed()
      }
      if (project.error && host.error === project.error) host.error = ''
      projects.get(resolved)?.connect(route)
    } catch (error) {
      if (!signal.aborted && !project.closed) project.report(error.message)
    } finally {
      if (!signal.aborted) project.verifying = false
    }
  }
  function suspend(temporary = false) {
    validation?.abort()
    host.feed?.close()
    delete host.feed
    for (const p of projects.values()) {
      p.verifying = false
      if (p.online) p.disconnect(temporary)
    }
    for (const job of host.attempts.values()) job.cancel?.()
    host.attempts.clear()
  }
  function statusChanged(status) {
    // A failed start leaves a deliberately stopped profile stopped. An
    // ordinary connection retry must never silently override that choice.
    if (host.profile.stopped && ['idle', 'offline'].includes(status.phase))
      status = { ...status, phase: 'stopped' }
    if (status.phase === 'reconnecting' && host.status.phase === 'reconnecting') {
      host.status = status
      return
    }
    if (
      status.route === host.status.route &&
      status.phase === host.status.phase &&
      status.error === host.status.error
    )
      return
    suspend(status.phase === 'reconnecting' || status.phase === 'offline')
    host.status = status
    host.serviceError = ''
    if (status.phase === 'stopped') host.profile.stopped = true
    if (status.phase === 'idle') host.error = ''
    if (status.phase === 'online') {
      host.error = ''
      host.profile = status.profile
      validation = new AbortController()
      const { signal } = validation
      host.feed = hostEvents(host, status.route)
      // Verify the active directory first, and avoid opening a whole history of
      // workspaces at once when several machines reconnect together.
      const paths = [...new Set([host.ctx.directory, ...host.ctx.projects].filter(Boolean))]
      async function next() {
        while (paths.length && !signal.aborted) await verify(paths.shift())
      }
      void next()
      void next()
    }
  }
  function close() {
    suspend()
    for (const p of projects.values()) p.close()
    projects.clear()
  }
  async function disconnect() {
    if (host.operation || !host.attached) return
    const items = Object.values(host.drafts)
    if (
      [...projects.values()].some((p) => p.cli.runs.size) &&
      !confirm('断开连接会中断正在运行的命令行会话，仍要断开？')
    )
      return
    if (
      items.some((item) => item.sending || item.consultation?.controller) &&
      !confirm('正在发送或协作中，仍要断开连接？草稿将保留，队列将暂停。')
    )
      return
    host.operation = { action: 'disconnect' }
    host.serviceError = ''
    desk.changed()
    try {
      for (const p of projects.values()) p.outbox.pause()
      const active = items.map((item) => item.consultation).filter((run) => run?.controller)
      for (const run of active) run.controller.abort()
      if (active.length)
        await Promise.race([
          Promise.allSettled(active.map((run) => run.turn)),
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ])
      for (const project of projects.values()) project.disk.flush()
      const result = await desktop.disconnect(host.id)
      host.serviceError = result?.error
    } catch {
      host.serviceError = '断开连接失败，请重试'
    } finally {
      host.operation = null
      desk.changed()
    }
  }
  return host
}

export function createWorkbench(desktop) {
  const hosts = new Map()
  const recent = new Map()
  let connectID = 0
  let pendingFocus
  const desk = {
    ...signal(),
    desktop,
    hosts,
    select,
    touch,
    drop,
    init,
    connect,
    service,
    control,
    configure,
    ensure,
    layout,
    fallback,
    preference,
    toggle,
    settings: null,
    log: null,
    showLog(id = '', form) {
      desk.log = id
      desk.logForm = form
      desk.changed()
    },
    testTarget: null,
    diagnose(profile, logID) {
      // Snapshot just the connection fields. Do not send project or draft data.
      if (profile) {
        const { id, host, user, sshPort, port, autoPort, prefix, startService } = profile
        desk.testTarget = {
          form: { id, host, user, sshPort, port, autoPort, prefix, startService },
          logID,
        }
      } else desk.testTarget = null
      desk.changed()
    },
    picker: null,
    preferences: {},
    requestSignal(signal) {
      return AbortSignal.any([
        signal,
        AbortSignal.timeout(waitSeconds(desk.preferences.connectionTimeout) * 1000),
      ])
    },
    order: [],
    folded: new Set(),
    active: null,
    adding: false,
    ready: false,
    theme: 'system',
    profiles: [],
    cacheLimit: 0,
    phase: 'idle',
    error: '',
    cacheError: '',
    showSettings(key = 'general', hostID) {
      desk.settings = key ? { key, hostID } : null
      desk.error = ''
      desk.changed()
    },
    pick(host, draft) {
      // Keep the selected engine through directory browsing and SSH setup.
      // undefined reopens the last session, '' starts a new OpenCode chat.
      if (!desk.picker || !host) {
        desk.pickerPaths = new Map()
        desk.pickerDraft = draft
      }
      desk.picker = host?.id
      desk.changed()
      if (host) void ensure(host)
    },
    openForm(value, draft) {
      desk.adding = value
      if (!desk.picker) desk.pickerDraft = draft
      desk.error = ''
      desk.changed()
    },
    async forget(id) {
      const result = await desktop.forget(id)
      if (result.error) desk.error = result.error
      else {
        const host = hosts.get(id)
        host?.close()
        hosts.delete(id)
        desk.profiles = result.profiles
        layout()
        if (desk.active === host) fallback()
        if (!hosts.size) desk.settings = null
      }
      desk.changed()
    },
    cancel() {
      if (desk.connecting) void desktop.disconnect(desk.connecting)
      desk.connecting = null
      pendingFocus = null
      ++connectID
      desk.phase = 'idle'
      desk.changed()
    },
  }
  function drop(project, id) {
    for (const [key, item] of recent)
      if (item.project === project && (!id || item.id === id)) recent.delete(key)
  }
  function touch(project, id) {
    if (!id || project.closed) return
    const key = project.host.id + '\0' + project.directory + '\0' + id
    recent.delete(key)
    recent.set(key, { project, id })
    // Keep requests and session metadata even if their heavy body is evicted.
    if (recent.size <= 20) return
    for (const [entry, { project: p, id: sid }] of recent) {
      const { d } = p
      if (
        p.current() === sid ||
        p.cli.runs.has(sid) ||
        (cliEngine(sid) && (!desk.cacheLimit || desk.cacheError)) ||
        d.awaitingStatus.has(sid) ||
        d.permission[sid]?.length ||
        d.question[sid]?.length ||
        ['busy', 'retry'].includes(d.session_status[sid]?.type) ||
        p.history?.loading(sid)
      )
        continue
      p.disk.flush()
      if (cliEngine(sid)) p.cli.evict(sid)
      else p.evict(sid)
      recent.delete(entry)
      if (recent.size <= 20) break
    }
  }
  async function preference(key, value, id) {
    const result = await desktop.preference({ key, value, id })
    if (result?.error) desk.error = result.error
    else if (!id) desk.preferences[key] = value
    else if (['auto', 'alias'].includes(key) && hosts.has(id))
      hosts.get(id).profile[key] = key === 'alias' ? value.trim() : value
    if (key !== 'pending' || result?.error) desk.changed()
    return !result?.error
  }
  function layout() {
    const keys = new Set(
      [...hosts.values()].flatMap((h) => h.ctx.projects.map((dir) => h.id + '\0' + dir)),
    )
    desk.order = [...new Set([...desk.order.filter((k) => keys.has(k)), ...keys])]
    for (const key of desk.folded) if (!keys.has(key)) desk.folded.delete(key)
  }
  function toggle(key) {
    if (desk.folded.has(key)) desk.folded.delete(key)
    else desk.folded.add(key)
    void preference('folded', [...desk.folded])
    desk.changed()
  }
  function fallback() {
    const [id] = desk.order[0]?.split('\0') || []
    desk.active = hosts.get(id) || hosts.values().next().value || null
    desk.active?.patch({}, true)
  }
  function select(host, directory = host.ctx.directory, id = host.selected(directory)) {
    if (hosts.get(host.id) !== host) return
    const p = host.projects.get(directory)
    if (directory && !p) return
    const prior = desk.active
    prior?.projects.get(prior.ctx.directory)?.disk.flushDrafts()
    const focus = prior !== host
    desk.active = host
    const key = host.id + '\0' + directory
    if (desk.folded.has(key)) toggle(key)
    host.error = p?.errors.get(id) || p?.error || ''
    p?.errors.delete(id)
    if (focus || host.ctx.directory !== directory || host.selected(directory) !== id)
      host.patch({ directory, sessionID: id }, true)
    if (p) {
      p.hiddenSelection = null
      p.d.unread.delete(id)
      p.d.failed.delete(id)
      if (id) {
        touch(p, id)
        if (cliEngine(id)) p.cli.select(id)
        else void p.disk.read(id)
      }
      if (!p.online) void host.verify(directory)
      p.ensureConfig()
      void ensure(host)
    }
    desk.changed()
  }
  async function configure(action, limit) {
    const previous = desk.cacheLimit
    if (action === 'configure' && previous && limit) {
      for (const host of hosts.values())
        for (const project of host.projects.values()) project.disk.flush()
    }
    desk.cacheBusy = action === 'clear' || !limit || !previous
    const result = await desktop
      .cache({ action, limit })
      .catch(() => ({ error: '本地记录暂不可用' }))
    desk.cacheBusy = false
    if (result?.error) {
      desk.cacheError = result.error
      desk.cacheLimit = (await desktop.read()).cacheLimit || 0
    } else {
      desk.cacheLimit = result.limit
      desk.cacheError = ''
    }
    const reset = action === 'clear' || !desk.cacheLimit
    if (reset || !previous) {
      for (const h of hosts.values()) {
        for (const project of h.projects.values()) {
          project.disk.clear()
          if (!reset && !result?.error) {
            project.disk.retain()
            for (const id of project.d.coverage.keys()) project.disk.snapshot(id)
          }
        }
        if (!reset && !result?.error) {
          for (const [key, draft] of Object.entries(h.drafts)) {
            const [dir, id] = key.split('\0')
            if (draft.text) h.projects.get(dir)?.disk.draft(id, draft.text)
          }
        }
      }
    }
    desk.changed()
    return result
  }
  function attach(profile) {
    const host = createHost(desk, profile)
    hosts.set(host.id, host)
    return host
  }
  // Only a foreground form may open a picker. An SSH completion for a
  // previously selected project must never move the user's current selection.
  function complete(id) {
    const host = hosts.get(id)
    if (!host?.status.route) {
      pendingFocus = id
      return
    }
    pendingFocus = null
    if (!desk.active) desk.active = host
    desk.adding = false
    if (desk.settings) desk.settings = { key: 'hosts', hostID: id }
    else desk.pick(host, desk.pickerDraft)
    desk.changed()
  }
  function status(state) {
    const old = hosts.get(state.previousID)
    if (old) {
      old.attached = false
      old.statusChanged({ phase: 'idle' })
    }
    let host = hosts.get(state.id)
    if (state.profile) {
      if (!host) host = attach(state.profile)
      host.profile = state.profile
      desk.profiles = [state.profile, ...desk.profiles.filter((p) => p.id !== state.id)]
    }
    if (host) {
      host.attached = state.phase !== 'idle'
      if (!host.attached) host.opening = null
      host.statusChanged(state)
    }
    if (
      !host ||
      state.id === desk.connecting ||
      (state.previousID && state.previousID === desk.connecting)
    ) {
      const finished = ['online', 'idle'].includes(state.phase)
      desk.phase = finished ? 'idle' : state.phase
      desk.connecting = finished ? null : state.id
    }
    if (state.id === pendingFocus && state.phase === 'online') complete(state.id)
    else desk.changed()
  }
  function ensure(host, restore = false) {
    if (host.opening) return host.opening
    if (host.operation || !['idle', 'offline'].includes(host.status.phase) || host.profile.stopped)
      return
    host.serviceError = ''
    host.statusChanged({ id: host.id, phase: 'connecting' })
    const request = connect(
      restore ? { ...host.profile, restore: true } : host.profile,
      true,
    ).finally(() => {
      if (host.opening === request) host.opening = null
    })
    host.opening = request
    return host.opening
  }
  async function connect(profile, background = false) {
    const attempt = background ? null : ++connectID
    if (!background) {
      desk.error = ''
      desk.errorLogID = null
      desk.phase = 'connecting'
      desk.connecting = profile.id
    }
    desk.changed()
    const result = await desktop.connect(profile).catch(() => ({ error: '连接失败，请稍后重试' }))
    if (!background && attempt !== connectID) return
    if (result?.error) {
      const host = hosts.get(profile.id)
      if (host && host.status.phase === 'connecting')
        host.statusChanged({ phase: 'idle', id: host.id, error: result.error })
      if (!background) {
        desk.error = result.error
        desk.errorLogID = result.logID
      }
    } else if (result?.id && !background) complete(result.id)
    if (!background) {
      desk.phase = 'idle'
      desk.connecting = null
    }
    desk.changed()
    return result?.id
  }
  async function service(action, profile) {
    desk.error = ''
    desk.errorLogID = null
    desk.phase = { start: 'starting', stop: 'stopping', restart: 'restarting' }[action]
    desk.connecting = profile.id
    desk.changed()
    try {
      const result = await desktop.service({ action, profile })
      if (result?.error) {
        desk.error = result.error
        desk.errorLogID = result.logID
      } else if (result?.stopped) {
        desk.profiles = (await desktop.read()).profiles
        for (const p of desk.profiles) {
          const host = hosts.get(p.id)
          if (!host) continue
          host.profile = p
          if (!host.attached && p.stopped) host.statusChanged({ phase: 'stopped' })
        }
      } else if (result?.id) complete(result.id)
      return result
    } catch {
      desk.error = '未能确认服务状态，请查看日志'
    } finally {
      desk.phase = 'idle'
      desk.connecting = null
      desk.changed()
    }
  }
  async function control(host, action, directory) {
    if (
      host.operation ||
      hosts.get(host.id) !== host ||
      !['idle', 'offline', 'online', 'stopped'].includes(host.status.phase)
    )
      return
    const finished = Promise.withResolvers()
    const route = host.status.route
    let retained = false
    host.operation = { action, finished: finished.promise }
    host.serviceError = ''
    desk.changed()
    try {
      const request = host.attached
        ? { id: host.id, route: host.status.route, directory }
        : { profile: host.profile }
      const result = await desktop.service({ ...request, action })
      if (result?.stopped) {
        host.statusChanged({ phase: 'stopped', id: host.id })
      }
      retained = !!route && host.status.route === route
      host.serviceError = result?.error
      return result
    } catch {
      for (const project of host.projects.values()) project.outbox.pause()
      host.serviceError = '未能确认服务状态，请查看日志'
    } finally {
      host.operation = null
      finished.resolve(retained)
      // A cancelled confirmation or an unsent stop keeps the original route.
      // Recheck pending jobs that became eligible while delivery was blocked.
      if (retained) for (const project of host.projects.values()) project.outbox.check()
      desk.changed()
    }
  }
  function init() {
    const off = desktop.status(status)
    const events = desktop.events((packet) => {
      for (const host of hosts.values())
        if (host.feed?.route === packet.route) host.feed.receive(packet)
    })
    desktop.read().then((data) => {
      desk.profiles = data.profiles
      desk.theme = data.theme
      desk.cacheLimit = data.cacheLimit
      desk.preferences = data.preferences
      desk.order = data.preferences.order
      desk.folded = new Set(data.preferences.folded)
      const ids = data.resumeHosts || [data.profiles[0]?.id]
      const profiles = [...data.profiles].sort(
        (a, b) =>
          Number(b.id === (data.lastHost || ids[0])) - Number(a.id === (data.lastHost || ids[0])),
      )
      for (const p of profiles) if (!hosts.has(p.id)) attach(p)
      for (const link of data.agentSessions || [])
        hosts.get(link.id)?.projects.get(link.directory)?.cli.restore(link)
      layout()
      desk.active =
        [...hosts.values()].find((h) => h.ctx.directory) || hosts.values().next().value || null
      // Let the visible conversation go first on the single SQLite worker.
      // The catalogs of dormant projects must not delay its preview.
      const active = desk.active
      const first = active?.projects.get(active.ctx.directory)
      if (first) {
        first.restoring = first.disk.list()
        if (cliEngine(active.ctx.sessionID)) first.cli.select(active.ctx.sessionID)
        else void first.disk.read(active.ctx.sessionID)
      }
      for (const host of hosts.values())
        for (const project of host.projects.values())
          if (project !== first) project.restoring = project.disk.list()
      for (const state of data.states) status(state)
      if (desk.preferences.restore) {
        for (const host of hosts.values()) {
          if (
            !host.attached &&
            ids.includes(host.id) &&
            host.profile.auto !== false &&
            ((host === active && host.ctx.directory) || host.activity.size)
          )
            void ensure(host, true)
        }
      }
      desk.ready = true
      desk.changed()
    })
    function beforeClose(event) {
      for (const host of hosts.values()) {
        for (const p of host.projects.values()) {
          p.disk.flush()
          if (p.cli.runs.size) event.preventDefault()
        }
        if (host.pending(null, true)) event.preventDefault()
      }
    }
    window.addEventListener('beforeunload', beforeClose)
    return () => {
      off()
      events()
      window.removeEventListener('beforeunload', beforeClose)
      for (const h of hosts.values()) h.close()
      hosts.clear()
    }
  }
  return desk
}
