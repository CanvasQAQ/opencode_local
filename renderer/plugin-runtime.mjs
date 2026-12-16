import { allowedEvent, commandContext, request, sessionInfo } from './plugin-api.mjs'

export function startWorker(plugin, host) {
  const worker = new Worker('/plugin-worker/' + plugin.digest + '.js')
  const queue = []
  let ready = false,
    stopped = false,
    sequence = 0,
    gesture = null
  const timer = setTimeout(() => fail('启动超时'), 10000)
  function stop() {
    stopped = true
    clearTimeout(timer)
    worker.terminate()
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
  // A command can prompt for a save, reply, or insert once, only in its original session.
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
        const value = await request(plugin, host.current, data.method, data.args, consume)
        if (!stopped) worker.postMessage({ ...frame, value })
      } catch (e) {
        if (!stopped) worker.postMessage({ ...frame, error: e.message || '插件请求失败' })
      }
    }
  }
  return {
    stop,
    event,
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
