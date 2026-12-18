import { useEffect, useState, useMemo, useRef, useCallback } from 'react'
import { applyDirectoryEvent } from '@/sync/event-reducer'
import { sortMessagesChronologically } from '@/sync/message-ordering'
import { projectCommands } from '../desktop/remote-metadata.cjs'
import { byId, createHistory, pages } from './history.mjs'
import { isTemporary, retryCleanup } from './consultation-api.mjs'

export const clean = (path) => path?.replace(/\/+$/, '') || '/'
export const leaf = (path) => path?.split('/').pop() || path
export function urlFor(path, directory) {
  const target = new URL('/api' + path, location.origin)
  if (directory && !target.searchParams.has('directory'))
    target.searchParams.set('directory', directory)
  return target.pathname + target.search
}
export function remote(directory) {
  return async (path, options = {}) => {
    const { onCursor, ...init } = options
    let res
    try {
      res = await fetch(urlFor(path, directory), {
        ...init,
        redirect: 'error',
        headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      })
    } catch {
      throw Error('连接中断，请核对会话状态后重试')
    }
    const text = await res.text().catch(() => {
      throw Error('响应读取中断，请核对服务端状态后重试')
    })
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }
    if (!res.ok) {
      const detail =
        data?.data?.message ||
        data?.error?.data?.message ||
        data?.error?.message ||
        data?.message ||
        data?.error ||
        data
      const error = Error(
        (typeof detail === 'string' ? detail : detail && JSON.stringify(detail)) ||
          '请求失败 (' + res.status + ')',
      )
      error.status = res.status
      throw error
    }
    onCursor?.(res.headers.get('x-next-cursor'))
    return data
  }
}
export const post = (api, path, body = {}) => api(path, { method: 'POST', body })
export function defaultsFor(d, sessionID, agentName) {
  const agents = d.agent
  const last = d.message[sessionID]?.findLast((m) => m.role === 'user')
  const session = d.session.find((s) => s.id === sessionID)
  const knownAgent = (name) => agents.find((a) => a.name === name)
  const agent =
    knownAgent(agentName) ||
    knownAgent(last?.agent) ||
    knownAgent(session?.agent) ||
    knownAgent(d.defaults?.default_agent) ||
    knownAgent('build') ||
    (agents.length === 1 ? agents[0] : undefined)
  const keyOf = (model) => model && model.providerID + '/' + (model.modelID || model.id)
  const knownModel = (key) => d.models.find((m) => m.key === key)
  const providerDefaults = [
    ...new Set(Object.entries(d.providerDefaults || {}).map(([p, m]) => p + '/' + m)),
  ]
  const model =
    knownModel(keyOf(last?.model)) ||
    knownModel(keyOf(session?.model)) ||
    knownModel(keyOf(agent?.model)) ||
    knownModel(d.defaults?.model) ||
    (providerDefaults.length === 1 ? knownModel(providerDefaults[0]) : undefined) ||
    (d.models.length === 1 ? d.models[0] : undefined)
  return { agent: agent?.name || '', model: model?.key || '' }
}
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
  live: false,
  revision: 0,
  loaded: {},
})
const grouped = (items) => {
  const map = Object.create(null)
  for (const item of items) (map[item.sessionID] ??= []).push(item)
  for (const items of Object.values(map)) items.sort(byId)
  return map
}
export function useDirectory(
  directory,
  sessionID,
  online,
  report,
  pauseQueues,
  projectRevision,
  profileID,
) {
  const api = useMemo(() => remote(directory), [directory])
  const data = useRef(null)
  if (!data.current) data.current = initial()
  const d = data.current
  const selected = useRef(sessionID)
  selected.current = sessionID
  const [configRevision, reload] = useState(0)
  const [, draw] = useState(0)
  const update = useCallback(() => draw((n) => n + 1), [])
  const seq = useRef({ todo: 0 })
  const refresh = useCallback(async () => {
    const k = (seq.current.list = 1 + (seq.current.list || 0))
    const rows = await pages(api, '/session')
    void retryCleanup(profileID, directory, report)
    if (d.includeArchives) {
      try {
        const inclusive = await pages(api, '/experimental/session', { archive: true })
        const seen = new Set(rows.map((s) => s.id))
        for (const s of inclusive)
          if (!seen.has(s.id) && s.time?.archived !== undefined) rows.push(s)
      } catch {
        if (!rows.some((s) => s.time?.archived)) report('服务端未提供完整的归档列表')
      }
    }
    if (k !== seq.current.list) return
    for (const s of rows) if (isTemporary(s)) d.temporary.add(s.id)
    d.session = rows
      .filter(
        (s) => !d.temporary.has(s.id) && s.directory && clean(s.directory) === clean(directory),
      )
      .sort(byId)
    d.sessionTotal = d.session.length
    d.ready = true
    update()
  }, [api])
  const history = useMemo(
    () => createHistory(api, d, sortMessagesChronologically, update, report),
    [api, d, update, report],
  )
  const reconcile = useCallback(
    async (withHistory = true) => {
      const id = selected.current
      const reading = withHistory && id && d.session.some((s) => s.id === id) && history.load(id)
      const settle = async (key, path, transform = (x) => x) => {
        const i = (seq.current[key] = (seq.current[key] || 0) + 1)
        const result = await api(path)
        if (seq.current[key] === i) {
          d[key] = transform(result)
          if (key === 'session_status')
            for (const s of d.session) d.session_status[s.id] ??= { type: 'idle' }
          update()
        }
      }
      await Promise.allSettled([
        refresh().catch((e) => report(e.message)),
        settle('permission', '/permission', grouped),
        settle('question', '/question', grouped),
        settle('session_status', '/session/status'),
      ])
      d.reminders?.snapshot()
      await reading
    },
    [api, history, refresh],
  )
  useEffect(() => {
    if (!online) return
    let active = true,
      frame = 0,
      recover = 0
    const stream = new EventSource(urlFor('/event', directory))
    let opened = false,
      restoreHistory
    function recoverSoon(id) {
      if (id && id === selected.current) restoreHistory = id
      if (!recover)
        recover = setTimeout(() => {
          recover = 0
          if (active) reconcile(!!restoreHistory && restoreHistory === selected.current)
          restoreHistory = undefined
        }, 600)
    }
    // Take the initial snapshot once the stream is subscribed. If the stream
    // stalls, still show the workspace and catch up when it does connect.
    let fallback = setTimeout(() => {
      fallback = null
      if (active) reconcile(false)
    }, 500)
    stream.onopen = () => {
      clearTimeout(fallback)
      if (opened) reload((n) => n + 1)
      const catchUp = opened || !fallback || d.ready
      opened = true
      d.live = true
      update()
      reconcile(catchUp)
    }
    stream.onerror = () => {
      d.live = false
      d.pauseConsultation?.()
      pauseQueues()
      update()
    }
    stream.onmessage = ({ data }) => {
      if (!active) return
      try {
        const packet = JSON.parse(data)
        if (packet.directory && clean(packet.directory) !== clean(directory)) return
        const event = packet.payload || packet
        const p = event.properties || {}
        // Creation can arrive before POST returns. Don't let private planning or
        // answer events reach the transcript, plugins, approvals or reminders.
        if (event.type.startsWith('session.') && isTemporary(p.info)) d.temporary.add(p.info.id)
        const sid = p.sessionID || p.info?.sessionID || p.part?.sessionID || p.info?.id
        if (d.temporary.has(sid)) return
        if (event.type === 'server.instance.disposed' || event.type === 'global.disposed') {
          d.pauseConsultation?.()
          reload((n) => n + 1)
        }
        if (p.info?.directory && clean(p.info.directory) !== clean(directory)) return
        if (event.type === 'session.error') {
          pauseQueues(p.sessionID)
          if (!p.sessionID || p.sessionID === selected.current)
            report(p.error?.data?.message || '服务端执行失败')
        }
        if (event.type.startsWith('session.') && p.info) {
          seq.current.list++
          if (!d.ready || p.info.time?.archived) recoverSoon()
        }
        if (event.type.startsWith('permission.')) seq.current.permission++
        if (event.type.startsWith('question.')) seq.current.question++
        // Even an unchanged todo event supersedes an older HTTP snapshot.
        if (event.type === 'todo.updated' && p.sessionID === selected.current) seq.current.todo++
        if (event.type.startsWith('session.')) seq.current.session_status++
        if (['session.status', 'session.idle', 'session.error'].includes(event.type)) {
          if (p.status?.type === 'retry') pauseQueues(p.sessionID)
          if (p.status?.type === 'busy' || p.status?.type === 'retry')
            d.awaitingStatus.get(p.sessionID)?.()
          d.awaitingStatus.delete(p.sessionID)
        }
        const result = applyDirectoryEvent(d, event, {
          onRefresh: recoverSoon,
        })
        d.reminders?.event(event)
        d.pluginEvent?.(event)
        if (
          event.type.startsWith('message.') &&
          (result === true || result?.changed || event.type.endsWith('.removed'))
        )
          history.event(event.type, p)
        const missing = result?.materialization
        if (missing && (!missing.sessionID || missing.sessionID === selected.current))
          recoverSoon(selected.current)
        if (
          event.type === 'session.idle' ||
          p.status?.type === 'idle' ||
          event.type === 'session.error'
        ) {
          d.revision++
          recoverSoon(p.sessionID)
        }
        if (event.type === 'session.diff' || event.type === 'file.edited') d.revision++
        if (!frame)
          frame = requestAnimationFrame(() => {
            frame = 0
            update()
          })
      } catch {
        recoverSoon(selected.current)
      }
    }
    const check = setInterval(() => {
      if (!d.live) reconcile()
    }, 5000)
    return () => {
      active = false
      stream.close()
      clearTimeout(fallback)
      history.cancel()
      clearTimeout(recover)
      clearInterval(check)
      cancelAnimationFrame(frame)
      d.live = false
      d.configReady = false
    }
  }, [online, api, pauseQueues, history, reconcile])
  useEffect(() => {
    if (!online) return
    let active = true
    const capabilities = [
      ['commands', '/command'],
      ['skills', '/skill'],
      ['agent', '/agent'],
      ['models', '/config/providers'],
      ['defaults', '/config'],
    ].map(([name, path]) =>
      api(path)
        .catch((e) => {
          if (name === 'models' && [404, 405, 502].includes(e.status)) return api('/provider')
          throw e
        })
        .then((items) => {
          if (!active) return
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
                    key: p.id + '/' + (m.id || id),
                  })),
                )
              : items
          update()
        })
        .catch((e) => {
          if (!active) return
          if (name === 'models' || name === 'agent') report(e.message)
          if (name === 'commands') d.imageLimits = null
          d[name] = name === 'defaults' ? {} : []
          update()
        }),
    )
    Promise.all(capabilities).then(() => {
      if (active) {
        d.configReady = true
        update()
      }
    })
    return () => {
      active = false
    }
  }, [online, api, configRevision, projectRevision])
  const exists = d.session.some((s) => s.id === sessionID)
  useEffect(() => {
    if (!online || !sessionID || !exists) return
    const controller = new AbortController()
    const { signal } = controller
    const request = ++seq.current.todo
    api('/session/' + sessionID + '/todo', { signal })
      .then((items) => {
        if (signal.aborted || request !== seq.current.todo || !Array.isArray(items)) return
        d.todo[sessionID] = items
        update()
      })
      .catch(() => {})
    return () => controller.abort()
  }, [sessionID, exists, online, api, d.live, configRevision, projectRevision])
  useEffect(() => {
    if (!online || !sessionID || !exists) return
    const controller = new AbortController()
    const { signal } = controller
    history.load(sessionID)
    api('/session/' + sessionID + '/children', { signal })
      .then((children) => {
        for (const child of children)
          if (
            child.directory &&
            clean(child.directory) === clean(directory) &&
            !d.session.some((s) => s.id === child.id)
          )
            d.session.push(child)
        d.session.sort(byId)
        update()
      })
      .catch(() => {})
    return () => {
      controller.abort()
      history.cancel()
    }
  }, [sessionID, exists, online, history])
  return {
    reloadConfig: () => reload((n) => n + 1),
    api,
    d,
    refresh,
    history: history.load,
    reconcile,
    update,
  }
}
