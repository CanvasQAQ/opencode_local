'use strict'

// This function is delivered as a dedicated worker script. It never runs in Node.
// The host treats all postMessage traffic, including hand-crafted RPCs, as untrusted.
function workerMain(start) {
  // Worker scripts share a browser origin. Drop ambient storage and cross-worker
  // channels before loading a plugin, including their inherited accessors.
  function remove(target, names) {
    for (let object = target; object; object = Object.getPrototypeOf(object)) {
      for (const key of names) if (Object.hasOwn(object, key)) Reflect.deleteProperty(object, key)
    }
  }
  remove(self, [
    'indexedDB',
    'caches',
    'BroadcastChannel',
    'SharedWorker',
    'Worker',
    'Notification',
  ])
  remove(self.navigator, ['storage', 'storageBuckets', 'locks', 'serviceWorker'])
  const commands = new Map()
  const listeners = new Map()
  const pending = new Map()
  let sequence = 0
  function request(method, ...args) {
    return new Promise((resolve, reject) => {
      const id = ++sequence
      pending.set(id, { resolve, reject })
      try {
        postMessage({ type: 'request', id, method, args })
      } catch (error) {
        pending.delete(id)
        reject(error)
      }
    })
  }
  const api = {
    host: {
      onChange(callback) {
        if (typeof callback !== 'function') throw Error('主机回调无效')
        return api.events.on('host.changed', callback)
      },
      exec(program, args = []) {
        return request('host.exec', program, args)
      },
      fetch(url, options = {}) {
        return request('host.fetch', url, options)
      },
    },
    status: {
      create(options) {
        const id = options?.id
        const ready = request('status.create', options)
        // A failed create must never let this handle modify another item with the same ID.
        let tail = ready.catch(() => {})
        let disposed
        function enqueue(method, ...args) {
          const result = tail.then(() => ready).then(() => request(method, id, ...args))
          tail = result.catch(() => {})
          return result
        }
        return {
          ready,
          update(patch) {
            if (disposed) return Promise.reject(Error('状态项已移除'))
            return enqueue('status.update', patch)
          },
          dispose() {
            return (disposed ??= enqueue('status.dispose'))
          },
        }
      },
    },
    commands: {
      register(id, callback) {
        if (commands.has(id) || typeof callback !== 'function') throw Error('无效或重复的插件命令')
        commands.set(id, callback)
        return () => commands.delete(id)
      },
    },
    events: {
      on(name, callback) {
        if (!listeners.has(name)) listeners.set(name, new Set())
        const list = listeners.get(name)
        list.add(callback)
        return () => list.delete(callback)
      },
    },
  }
  for (const method of [
    'host.current',
    'host.authorize',
    'host.readText',
    'host.stat',
    'projects.current',
    'sessions.current',
    'sessions.list',
    'messages.list',
    'composer.get',
    'composer.insert',
    'storage.get',
    'storage.set',
    'settings.get',
    'theme.current',
    'notifications.send',
    'files.read',
    'files.save',
    'permissions.list',
    'permissions.reply',
    'ui.show',
  ]) {
    const [group, key] = method.split('.')
    api[group] ??= {}
    api[group][key] = (...args) => request(method, ...args)
  }
  const describe = (e) => String(e?.message || e).slice(0, 300)
  self.onmessage = async ({ data }) => {
    if (data.type === 'result') {
      const task = pending.get(data.id)
      pending.delete(data.id)
      if (task) data.error ? task.reject(Error(data.error)) : task.resolve(data.value)
      return
    }
    try {
      if (data.type === 'command') {
        const run = commands.get(data.name)
        if (!run) throw Error('插件未注册此命令')
        await run(data.context)
      } else if (data.type === 'event') {
        for (const callback of listeners.get(data.name) || []) await callback(data.value)
      }
      postMessage({ type: 'complete', ticket: data.ticket })
    } catch (e) {
      postMessage({ type: 'complete', ticket: data.ticket, error: describe(e) })
    }
  }
  Promise.resolve()
    .then(() => start(api))
    .then(
      () => postMessage({ type: 'ready', commands: [...commands.keys()] }),
      (error) => postMessage({ type: 'failed', error: describe(error) }),
    )
}
module.exports = function workerSource(script) {
  return (
    "'use strict';\n(" +
    workerMain.toString() +
    ')(function(api){\n' +
    script +
    '\n;return activate(api)\n});'
  )
}
