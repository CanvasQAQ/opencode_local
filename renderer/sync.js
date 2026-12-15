import { useEffect, useState, useMemo, useRef, useCallback } from 'react'
import { applyDirectoryEvent } from '@/sync/event-reducer'
import { sortMessagesChronologically } from '@/sync/message-ordering'

export const clean = (path) => path?.replace(/\/+$/, '') || '/'
export const leaf = (path) => path?.split('/').pop() || path
export function urlFor(path, directory) {
  const target = new URL('/api' + path, location.origin)
  if (directory) target.searchParams.set('directory', directory)
  return target.pathname + target.search
}
export function remote(directory) {
  return async (path, options = {}) => {
    let res
    try {
      res = await fetch(urlFor(path, directory), {
        ...options,
        redirect: 'error',
        headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
        body: options.body ? JSON.stringify(options.body) : undefined,
      })
    } catch {
      throw Error('连接中断，请核对会话状态后重试')
    }
    const text = await res.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }
    if (!res.ok) throw Error(data?.error || '请求失败 (' + res.status + ')')
    return data
  }
}
export const post = (api, path, body = {}) => api(path, { method: 'POST', body })
export function defaultsFor(d, sessionID, agentName) {
  const agents = d.agent.filter((a) => a.mode !== 'subagent')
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
  session_diff: {},
  message: {},
  part: {},
  question: {},
  permission: {},
  todo: {},
  limit: 5000,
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
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
export function useDirectory(directory, sessionID, online, report) {
  const api = useMemo(() => remote(directory), [directory])
  const data = useRef(null)
  if (!data.current) data.current = initial()
  const d = data.current
  const selected = useRef(sessionID)
  selected.current = sessionID
  const [, draw] = useState(0)
  const update = useCallback(() => draw((n) => n + 1), [])
  const seq = useRef({})
  const refresh = useCallback(async () => {
    const k = (seq.current.list = 1 + (seq.current.list || 0))
    const rows = await api('/session?limit=2000')
    if (d.includeArchives) {
      try {
        const inclusive = await api('/experimental/session?archived=true&limit=2000')
        const seen = new Set(rows.map((s) => s.id))
        for (const s of inclusive)
          if (!seen.has(s.id) && s.time?.archived !== undefined) rows.push(s)
      } catch {
        if (!rows.some((s) => s.time?.archived)) report('服务端未提供完整的归档列表')
      }
    }
    if (k !== seq.current.list) return
    d.session = rows
      .filter((s) => s.directory && clean(s.directory) === clean(directory))
      .sort(byId)
    d.sessionTotal = d.session.length
    d.ready = true
    update()
  }, [api])
  const history = useCallback(
    async (id) => {
      if (!id) return
      const key = 'messages:' + id
      const k = (seq.current[key] = 1 + (seq.current[key] || 0))
      const rows = await api('/session/' + id + '/message')
      if (seq.current[key] !== k) return
      d.message[id] = sortMessagesChronologically(rows.map((r) => r.info))
      for (const row of rows) d.part[row.info.id] = row.parts.sort(byId)
      d.loaded[id] = true
      update()
    },
    [api],
  )
  const reconcile = useCallback(async () => {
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
    if (selected.current && d.session.some((s) => s.id === selected.current))
      await history(selected.current).catch((e) => report(e.message))
  }, [api])
  useEffect(() => {
    if (!online) return
    let active = true,
      frame = 0,
      recover = 0
    const stream = new EventSource(urlFor('/event', directory))
    function recoverSoon() {
      if (!recover)
        recover = setTimeout(() => {
          recover = 0
          if (active) reconcile()
        }, 600)
    }
    stream.onopen = () => {
      d.live = true
      update()
      reconcile()
    }
    stream.onerror = () => {
      d.live = false
      d.interruption = (d.interruption || 0) + 1
      update()
    }
    stream.onmessage = ({ data }) => {
      if (!active) return
      try {
        const packet = JSON.parse(data)
        if (packet.directory && clean(packet.directory) !== clean(directory)) return
        const event = packet.payload || packet
        const p = event.properties || {}
        if (p.info?.directory && clean(p.info.directory) !== clean(directory)) return
        if (event.type === 'session.error' && (!p.sessionID || p.sessionID === selected.current)) {
          d.interruption = (d.interruption || 0) + 1
          report(p.error?.data?.message || '服务端执行失败')
        }
        if (event.type.startsWith('session.') && p.info) {
          seq.current.list++
          if (!d.ready || p.info.time?.archived) recoverSoon()
        }
        if (event.type.startsWith('message.')) {
          const sourceID = p.sessionID || p.info?.sessionID || p.part?.sessionID
          if (sourceID && d.loaded[sourceID]) seq.current['messages:' + sourceID]++
        }
        if (event.type.startsWith('permission.')) seq.current.permission++
        if (event.type.startsWith('question.')) seq.current.question++
        if (event.type.startsWith('session.')) seq.current.session_status++
        const result = applyDirectoryEvent(d, event, {
          onRefresh: recoverSoon,
        })
        if (result?.materialization) recoverSoon()
        if (
          event.type === 'session.idle' ||
          p.status?.type === 'idle' ||
          event.type === 'session.error'
        ) {
          d.revision++
          recoverSoon()
        }
        if (event.type === 'session.diff' || event.type === 'file.edited') d.revision++
        if (!frame)
          frame = requestAnimationFrame(() => {
            frame = 0
            update()
          })
      } catch {
        recoverSoon()
      }
    }
    const capabilities = [
      ['commands', '/command'],
      ['skills', '/skill'],
      ['agent', '/agent'],
      ['models', '/config/providers'],
      ['defaults', '/config'],
    ].map(([name, path]) =>
      api(path, { signal: AbortSignal.timeout(12000) })
        .then((items) => {
          if (!active) return
          if (name === 'models') d.providerDefaults = items.default || {}
          d[name] =
            name === 'models'
              ? items.providers.flatMap((p) =>
                  Object.values(p.models).map((m) => ({
                    ...m,
                    providerID: p.id,
                    key: p.id + '/' + m.id,
                  })),
                )
              : items
          update()
        })
        .catch(() => {
          if (!active) return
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
    reconcile()
    const check = setInterval(() => {
      if (!d.live) reconcile()
    }, 5000)
    return () => {
      active = false
      stream.close()
      clearTimeout(recover)
      clearInterval(check)
      cancelAnimationFrame(frame)
      d.live = false
      d.configReady = false
    }
  }, [online, api])
  const exists = d.session.some((s) => s.id === sessionID)
  useEffect(() => {
    if (!online || !sessionID || !exists) return
    history(sessionID).catch((e) => report(e.message))
    api('/session/' + sessionID + '/todo')
      .then((items) => {
        d.todo[sessionID] = items
        update()
      })
      .catch(() => {})
    api('/session/' + sessionID + '/children')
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
  }, [sessionID, exists, online])
  return { api, d, refresh, history, reconcile, update }
}
