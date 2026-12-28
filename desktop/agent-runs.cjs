'use strict'

const { cliEngine, uuid } = require('./engines.cjs')
const { cursorTurn } = require('./cursor-agent.cjs')
const { inspectCursor } = require('./cursor-models.cjs')

// A CLI adapter owns its argv and native protocol. The runner owns dispatch,
// cancellation and identity. The renderer can request a turn, not a command.
const adapters = new Map([['cursor', { turn: cursorTurn, inspect: inspectCursor }]])

function createAgentRuns({ store, connections, cache }) {
  const runs = new Map()
  const removing = new Set()
  const catalogs = new Map()
  function cancelAll() {
    for (const run of runs.values()) run.abort.abort()
    for (const entry of catalogs.values()) entry.abort.abort()
    catalogs.clear()
  }
  function invalidate(id, route, projects) {
    for (const [key, entry] of catalogs) {
      if (
        entry.id === id &&
        (entry.route !== route || (projects && !projects.includes(entry.directory)))
      ) {
        entry.abort.abort()
        catalogs.delete(key)
      }
    }
    for (const run of runs.values()) {
      if (run.id === id && (run.route !== route || (projects && !projects.includes(run.directory))))
        run.abort.abort()
    }
  }
  async function handle(data, emit) {
    const { action, id, route, directory, sessionID, runID, text, fresh } = data
    const engine = cliEngine(sessionID)
    const adapter = adapters.get(engine?.value)
    if (!adapter || (action !== 'models' && engine.draft === sessionID)) throw Error('会话引擎无效')
    const host = connections.requireHost(data)
    const catalogKey = JSON.stringify([id, engine.value])
    const catalog = catalogs.get(catalogKey)
    if (action === 'models') {
      const scope = store.read().profiles.find((p) => p.id === id)?.workspace
      if (!scope?.projects.includes(directory)) throw Error('项目已变化')
      if (
        catalog &&
        catalog.route === route &&
        (!catalog.value || (!data.refresh && catalog.expires > Date.now()))
      )
        return catalog.pending
      catalog?.abort.abort()
      const { promise: flags, resolve } = Promise.withResolvers()
      const entry = { id, directory, route, abort: new AbortController(), flags }
      catalogs.set(catalogKey, entry)
      entry.pending = adapter
        .inspect(host, directory, entry.abort.signal, resolve)
        .then((value) => {
          entry.abort.signal.throwIfAborted()
          entry.value = value
          entry.expires = Date.now() + (value.models.length ? 300000 : 15000)
          return value
        })
        .catch((error) => {
          if (catalogs.get(catalogKey) === entry) catalogs.delete(catalogKey)
          throw error
        })
        .finally(resolve)
      return entry.pending
    }
    const key = JSON.stringify([id, directory, sessionID])
    const active = runs.get(key)
    if (action === 'stop') {
      if (active && active.runID === runID && active.route === route) active.abort.abort()
      return
    }
    if (active) throw Error('该会话仍在执行')
    if (removing.has(key)) throw Error('正在移除会话')
    const link = store.agentLink(data)
    if (action === 'remove') {
      removing.add(key)
      try {
        await cache.run({ action: 'forget', id, route, directory, sessionID })
        connections.requireHost(data)
        store.agentLink(data, { remove: true })
      } finally {
        removing.delete(key)
      }
      return
    }
    if (
      action !== 'send' ||
      typeof runID !== 'string' ||
      !uuid.test(runID) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.includes('\0')
    )
      throw Error('无效的消息')
    if (Buffer.byteLength(text) > 96 * 1024) throw Error('消息过长，请分段发送')
    const workspace = store.read().profiles.find((p) => p.id === id)?.workspace
    if (workspace?.directory !== directory || workspace.sessionID !== sessionID)
      throw Error('当前会话已变化，草稿已保留')
    if (fresh !== !link || (link && !link.nativeID))
      throw Error('无法确认原会话，请检查记录或新建会话')
    const abort = new AbortController()
    const run = { id, route, directory, runID, abort }
    runs.set(key, run)
    let failure
    try {
      const mode = data.mode ?? link?.mode ?? 'agent'
      const model = data.model ?? link?.model ?? ''
      let capabilities
      if (catalog && catalog.route === route) {
        capabilities = catalog.value
        if (!capabilities) {
          const cancelled = new Promise((done) =>
            abort.signal.addEventListener('abort', done, { once: true }),
          )
          capabilities = await Promise.race([catalog.flags, cancelled])
          abort.signal.throwIfAborted()
          connections.requireHost(data)
        }
      }
      const turn = adapter.turn({
        text,
        mode,
        model,
        capabilities,
        resume: link?.nativeID,
        bind(nativeID) {
          store.agentLink(data, { nativeID, mode, model })
          emit({ type: 'ready' })
        },
        emit,
      })
      const code = await host.runAgent(
        { directory, argv: turn.argv },
        (line) => {
          if (abort.signal.aborted) return
          try {
            turn.line(line)
          } catch (error) {
            failure = error
            abort.abort()
          }
        },
        abort.signal,
      )
      abort.signal.throwIfAborted()
      return { text: turn.finish(code) }
    } catch (error) {
      if (failure) throw failure
      if (abort.signal.aborted) return { stopped: true }
      throw error
    } finally {
      runs.delete(key)
    }
  }
  return {
    handle,
    invalidate,
    cancelAll,
    get busy() {
      return runs.size > 0
    },
  }
}

module.exports = { createAgentRuns }
