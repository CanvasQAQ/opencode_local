'use strict'
const path = require('node:path')
const fs = require('node:fs/promises')
const { Worker } = require('node:worker_threads')

function createLocalCache({ dir, store, connections }) {
  const folder = path.join(dir, 'history-cache')
  const file = path.join(folder, 'history.sqlite')
  let worker,
    sequence = 0,
    limit = store.read().cacheLimit
  const pending = new Map()
  const failure = () => Error('本地记录不可用，请清理缓存或稍后重试')
  function stop(current) {
    if (!current || worker !== current) return
    worker = null
    for (const job of pending.values()) job.reject(failure())
    pending.clear()
    return current.terminate()
  }
  function send(data) {
    if (!worker) {
      const current = (worker = new Worker(path.join(__dirname, 'cache-worker.cjs'), {
        workerData: { file },
      }))
      current.on('message', ({ key, failed, result }) => {
        const job = pending.get(key)
        pending.delete(key)
        if (failed) job?.reject(failure())
        else job?.resolve(result)
      })
      current.on('error', () => stop(current))
      current.on('exit', () => stop(current))
    }
    const key = ++sequence
    return new Promise((resolve, reject) => {
      pending.set(key, { resolve, reject })
      worker.postMessage({ key, data: { ...data, limit } })
    })
  }
  // Serialize configuration changes, forgetting a profile and queued writes.
  // No synchronous disk calls or unbounded retries on the Electron main thread.
  let tail = Promise.resolve(),
    queued = 0
  function schedule(task) {
    queued++
    const result = tail.then(task).finally(() => queued--)
    tail = result.catch(() => {})
    return result
  }
  async function close() {
    if (!worker) return
    let timer
    try {
      await Promise.race([
        send({ action: 'close' }),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 1500)
        }),
      ])
    } finally {
      clearTimeout(timer)
      await stop(worker)
    }
  }
  async function clear() {
    await close()
    initialized = false
    for (const suffix of ['', '-wal', '-shm', '-journal'])
      await fs.rm(file + suffix, { force: true })
  }
  function projects() {
    return store.read().profiles.map((p) => [p.id, p.workspace.projects])
  }
  async function prune() {
    if (!limit) return
    await fs.mkdir(folder, { recursive: true, mode: 0o700 })
    await send({ action: 'prune', projects: projects() })
  }
  let initialized = false
  async function command(data) {
    const { action, id, directory } = data
    if (action === 'configure') {
      store.cacheLimit(data.limit)
      limit = data.limit
      if (!limit) await clear()
    }
    if (action === 'clear') await clear()
    if (!limit) return { limit: 0, bytes: 0, count: 0 }
    if (!initialized) {
      await prune()
      initialized = true
    }
    if (['stats', 'configure', 'clear'].includes(action))
      return { limit, ...(await send({ action: 'stats' })) }
    if (action === 'search') return send({ action, term: data.term })
    if (!['save', 'retain', 'forget', 'list', 'read', 'draft', 'drafts'].includes(action))
      throw failure()
    if (
      !store
        .read()
        .profiles.find((p) => p.id === id)
        ?.workspace.projects.includes(directory)
    )
      throw failure()
    return send(data)
  }
  return {
    async run(data) {
      // Validate the generation at arrival. Flushed text may finish committing
      // after an intentional disconnect, before a later clear or prune.
      if (['save', 'retain', 'forget'].includes(data.action)) {
        if (!limit) return
        connections.requireHost(data)
      }
      if (queued > 100 && ['save', 'retain'].includes(data.action)) return Promise.reject(failure())
      return schedule(() => command(data))
    },
    prune: () =>
      schedule(prune).catch(() => {
        initialized = false
      }),
    close: () => schedule(close),
  }
}
module.exports = { createLocalCache }
