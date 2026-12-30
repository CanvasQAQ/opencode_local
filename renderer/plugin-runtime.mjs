import { allowedEvent, commandContext, request, sessionInfo } from './plugin-api.mjs'
import { statusRequest } from './plugin-status.mjs'
import { signal } from './signal.mjs'

// One source per project. Status ticks only invalidate the sidebar footer.
export function statusSource() {
  const changes = signal()
  const items = new Map()
  return {
    ...changes,
    items,
    publish(digest, values) {
      if (values.length) items.set(digest, values)
      else if (!items.delete(digest)) return
      changes.changed()
    },
  }
}

export function startWorker(plugin, host, source) {
  const worker = new Worker('/plugin-worker/' + plugin.digest + '.js')
  const queue = []
  const statuses = new Map()
  // Bind all host requests to this worker's original connection. The worker
  // supplies only method arguments, never a route, identity or directory.
  const instanceID = crypto.randomUUID()
  const { profileID, directory } = host.current
  const route = host.current.api?.route
  let usedHost = false
  let hostRevision = 0
  let authorization
  function sameHost() {
    return (
      !stopped &&
      profileID === host.current.profileID &&
      directory === host.current.directory &&
      route === host.current.api?.route
    )
  }
  async function queryHost(method, args) {
    if (!sameHost() || !route) throw Error('主机连接已变化')
    usedHost = true
    const result = await window.desktop.plugin({
      action: 'host',
      instanceID,
      id: profileID,
      route,
      directory,
      digest: plugin.digest,
      method,
      args,
    })
    if (!sameHost()) throw Error('主机连接已变化')
    if (result?.error) throw Error(result.error)
    if (method === 'host.authorize' && result.value) void notifyHost()
    return result.value
  }
  async function notifyHost() {
    const revision = ++hostRevision
    try {
      const current = await queryHost('host.current', [])
      if (revision !== hostRevision || current.authorization === authorization) return
      authorization = current.authorization
      event('host.changed', current)
    } catch (error) {
      if (sameHost() && revision === hostRevision)
        host.current.report(plugin.name + ' · ' + error.message)
    }
  }
  let pendingStatus
  function publish() {
    pendingStatus = null
    source.publish(plugin.digest, [...statuses.values()])
  }
  function status(method, args) {
    statusRequest(plugin, statuses, method, args)
    // Coalesce bursts, including multiple updates in one command.
    if (ready && !pendingStatus) pendingStatus = setTimeout(publish, 100)
  }
  let ready = false,
    stopped = false,
    sequence = 0,
    gesture = null
  const timer = setTimeout(() => fail('启动超时'), 10000)
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    clearTimeout(pendingStatus)
    statuses.clear()
    source.publish(plugin.digest, [])
    worker.terminate()
    if (usedHost) void window.desktop.plugin({ action: 'host-stop', instanceID }).catch(() => {})
  }
  function fail(message) {
    stop()
    host.current.report(plugin.name + ' · ' + message)
  }
  function send(task) {
    if (stopped) throw Error('插件未运行，请在插件管理中重新启用')
    if (!ready) {
      queue.push(task)
      return
    }
    const ticket = ++sequence
    if (task.type === 'command')
      gesture = { ticket, id: host.current.id, until: Date.now() + 30000 }
    worker.postMessage({ ...task, ticket })
  }
  // Saving, replying, inserting and prompting for host access share a single
  // command gesture, valid only in the original session.
  function consume(field = 'write') {
    if (!gesture || gesture[field] || gesture.id !== host.current.id || gesture.until < Date.now())
      throw Error('此操作需要用户主动执行插件命令')
    gesture[field] = true
  }
  function event(name, value) {
    if (ready && !stopped && allowedEvent(plugin, name)) send({ type: 'event', name, value })
  }
  worker.onerror = (e) => {
    e.preventDefault()
    fail(e.message || '无法启动插件')
  }
  worker.onmessage = async ({ data }) => {
    if (stopped || !data) return
    const error = typeof data.error === 'string' ? data.error.slice(0, 300) : ''
    if (data.type === 'ready' && !ready) {
      if (
        !Array.isArray(data.commands) ||
        plugin.commands.some((c) => !data.commands.includes(c.id))
      )
        return fail('插件未注册清单中的命令')
      clearTimeout(timer)
      ready = true
      if (statuses.size) publish()
      if (allowedEvent(plugin, 'host.changed')) void notifyHost()
      event('project.changed', { directory: host.current.directory })
      event('session.changed', sessionInfo(host.current.current))
      for (const task of queue.splice(0)) send(task)
    } else if (data.type === 'failed') fail(error || '启动失败')
    else if (data.type === 'complete') {
      if (gesture?.ticket === data.ticket) gesture = null
      if (error) host.current.report(plugin.name + ' · ' + error)
    } else if (data.type === 'request' && Number.isSafeInteger(data.id)) {
      const frame = { type: 'result', id: data.id }
      try {
        // Background listeners may send opted-in notifications but cannot take focus.
        if (data.method === 'ui.show') consume('view')
        const value = await request(
          plugin,
          { ...host.current, status, queryHost },
          data.method,
          data.args,
          consume,
        )
        if (!stopped) worker.postMessage({ ...frame, value })
      } catch (e) {
        if (!stopped) worker.postMessage({ ...frame, error: e.message || '插件请求失败' })
      }
    }
  }
  return {
    stop,
    event,
    refreshHost() {
      if (ready && !stopped && allowedEvent(plugin, 'host.changed')) void notifyHost()
    },
    sessionChanged(value) {
      gesture = null
      queue.length = 0
      event('session.changed', value)
    },
    run(command, context) {
      send({
        type: 'command',
        name: command.id,
        context: commandContext(plugin, host.current, context),
      })
    },
  }
}
