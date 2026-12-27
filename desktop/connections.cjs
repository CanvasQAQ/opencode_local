'use strict'

const { randomUUID } = require('node:crypto')
const { SshConnection } = require('./ssh.cjs')
const { createGateway } = require('./gateway.cjs')
const { remoteManager, idle } = require('./remote-plugins.cjs')
const { sameLogin } = require('./store.cjs')

// Every tunnel owns its retry timer, service lock and revocable gateway route.
// A profile ID identifies a workspace across restarts, never a live socket.
function createHost(request, { ssh, store, plugins, confirm, changed, protectedIDs, checkPort }) {
  const manage = remoteManager({
    ssh,
    store,
    plugins,
    confirm: async (options) => (await confirm(options)).response === 1,
  })
  let desired,
    gateway,
    route,
    timer,
    disposed = false,
    serviceBusy = false,
    epoch = 0,
    attempts = 0
  let state = { phase: 'idle', id: request.profile.id }
  function notify(phase, extra = {}) {
    const id = desired?.profile.id || state.id
    state = { phase, id, ...(id !== state.id ? { previousID: state.id } : {}), ...extra }
    changed(state)
  }
  function closeGateway() {
    gateway?.close()
    gateway = null
    route = null
  }
  async function disconnect() {
    disposed = true
    ++epoch
    desired = null
    clearTimeout(timer)
    closeGateway()
    notify('idle')
    await ssh.disconnect()
  }
  function retry() {
    if (
      disposed ||
      !desired ||
      ['stopping', 'stopped', 'restarting', 'starting'].includes(state.phase)
    )
      return
    closeGateway()
    clearTimeout(timer)
    if (++attempts > 4) {
      notify('offline', { error: '连接中断，请检查网络后重试' })
      return
    }
    notify('reconnecting', { attempts })
    timer = setTimeout(() => open('automatic'), Math.min(1000 * 2 ** (attempts - 1), 8000))
  }
  ssh.on('offline', retry)
  function connected(target, remember) {
    const { profile, connection } = desired
    checkPort(profile, target.port)
    connection.port = profile.port = target.port
    delete connection.resume
    if (remember) desired.profile = store.remember(profile, protectedIDs())
    else store.service(profile, false)
    gateway = createGateway(target)
    route = randomUUID()
    attempts = 0
    notify('online', {
      route,
      version: target.version,
      profile: store.read().profiles.find((p) => p.id === desired.profile.id),
    })
  }
  async function open(mode = 'initial') {
    const current = ++epoch
    const { connection } = desired
    if (mode !== 'automatic') notify('connecting')
    try {
      const target = await ssh.connect(
        mode === 'initial' ? connection : { ...connection, resume: true },
      )
      if (epoch !== current) return
      connected(target, mode === 'initial')
    } catch (error) {
      if (epoch !== current) return
      closeGateway()
      if (mode === 'automatic') return retry()
      const message =
        /[\u4e00-\u9fff]/.test(error.message) && !error.code
          ? error.message
          : '连接失败，请检查主机和本机配置'
      if (mode === 'initial') desired = null
      await ssh.disconnect()
      if (epoch === current) {
        notify(desired ? 'offline' : 'idle', { error: message })
        return { error: message }
      }
    }
  }

  async function controlService({ action, id, directory }, prepared) {
    if (!['start', 'restart', 'stop', 'reload'].includes(action)) throw Error('未知服务操作')
    const active = desired
    const request = active || prepared
    const { connection, profile } = request
    const confirmedPort = connection.port
    if (action !== 'start' && !confirmedPort)
      throw Error('请先连接服务，或在高级设置中指定服务端口')
    const host =
      (profile.user ? profile.user + '@' : '') +
      profile.host +
      (profile.sshPort ? ' · SSH ' + profile.sshPort : '') +
      ' · 服务端口 ' +
      confirmedPort
    if (action === 'reload') {
      const current = gateway
      const check = () => {
        const saved = store.read().profiles.find((p) => p.id === id)
        if (
          !current ||
          current !== gateway ||
          !directory ||
          saved?.workspace.directory !== directory
        )
          throw Error('项目已变化，请重新打开项目')
      }
      check()
      const { response } = await confirm({
        type: 'question',
        message: '重新加载当前项目？',
        detail:
          host +
          '\n' +
          directory +
          '\n重新读取技能、命令和配置。连接到此项目的其他客户端也会受到影响。',
        buttons: ['取消', '重新加载'],
        defaultId: 0,
        cancelId: 0,
      })
      if (response !== 1) return
      const call = (path) => {
        check()
        return current.pluginRequest(directory, path).catch(() => {
          throw Error('项目重新加载失败，请检查服务状态')
        })
      }
      if ((await call('/path'))?.directory !== directory) throw Error('服务端项目路径已变化')
      await idle(call)
      if ((await call('/instance/dispose')) !== true) throw Error('服务端未能重新加载项目')
      check()
      return { reloaded: true }
    }
    if (action === 'start' && state.phase === 'online') return
    if (action !== 'stop' && connection.prefixUnavailable)
      throw Error('无法读取以前的启动前缀，请重新填写')
    if (action !== 'start') {
      const verb = action === 'restart' ? '重启' : '停止'
      const { response } = await confirm({
        type: 'warning',
        message: verb + ' OpenCode 服务？',
        detail:
          host +
          '\n会中断此服务上所有项目的任务和终端，影响其他客户端。服务无响应时将强制结束进程。',
        buttons: ['取消', verb + '服务'],
        defaultId: 0,
        cancelId: 0,
      })
      if (response !== 1 || disposed || active !== desired) return
      if (connection.port !== confirmedPort) throw Error('服务端口已变化，请重新确认')
      // Persist the confirmed intent before the SSH command so app exit or
      // disconnection during stop cannot trigger a launch on next startup.
      if (action === 'stop') store.service(profile, true)
    }
    // Invalidate pending retries before touching the old tunnel. Retain the
    // workspace while offline and never persist the one-off start override.
    const current = ++epoch
    clearTimeout(timer)
    const wasOnline = state.phase === 'online'
    desired = request
    notify({ start: 'starting', restart: 'restarting', stop: 'stopping' }[action])
    closeGateway()
    let stopped = false
    try {
      if (action !== 'start') {
        await ssh.stopService(connection, action === 'restart')
        if (current !== epoch) return
        stopped = true
        if (action === 'stop') {
          connection.resume = true
          if (!active) desired = null
          notify(active ? 'stopped' : 'idle')
          return { stopped: true }
        }
      }
      const target = await ssh.connect({
        ...connection,
        startService: true,
        resume: !!confirmedPort,
      })
      if (current === epoch) connected(target, !active)
    } catch (error) {
      if (current !== epoch) return
      // A failed identity or launcher check can leave the original server alive.
      // Only try to reattach. Never relaunch behind a user's stop request.
      const target =
        wasOnline && !stopped
          ? await ssh
              .connect({ ...connection, startService: false, resume: true })
              .catch(() => null)
          : null
      if (current !== epoch) return
      if (target) connected(target, false)
      else {
        if (!active) desired = null
        notify(active ? 'offline' : 'idle')
      }
      throw error
    }
  }

  return {
    get id() {
      return state.id
    },
    get profile() {
      return desired?.profile || request.profile
    },
    get state() {
      return state
    },
    get gateway() {
      return gateway
    },
    get busy() {
      return serviceBusy || state.phase === 'connecting'
    },
    manage,
    runAgent: (request, onLine, signal) => ssh.runAgent(request, onLine, signal),
    disconnect,
    async connect() {
      if (disposed || this.busy) throw Error('正在处理连接，请稍后重试')
      const retrying = !!desired
      desired ??= request
      const result = await open(retrying ? 'retry' : 'initial')
      return result || { id: state.id }
    },
    async service(data) {
      if (disposed || this.busy) throw Error('正在处理服务操作，请稍后重试')
      serviceBusy = true
      try {
        return await controlService(data, request)
      } finally {
        serviceBusy = false
      }
    },
  }
}

function createConnections({
  store,
  plugins,
  confirm,
  status,
  prune,
  binaries,
  createSSH = () => new SshConnection({ binaries }),
}) {
  const hosts = new Set()
  let closing = false
  function get(id) {
    return [...hosts].find((h) => h.id === id)
  }
  function byRoute(route) {
    if (route) return [...hosts].find((h) => h.state.route === route && h.gateway)
  }
  function requireHost(data) {
    const host = get(data.id)
    if (!host || host.state.route !== data.route || !host.gateway)
      throw Error('连接已变化，请重新打开项目')
    return host
  }
  function create(request) {
    if (closing) throw Error('应用正在退出')
    const profile = request.profile
    if (
      [...hosts].some(
        (h) =>
          h.id === profile.id ||
          (sameLogin(h.profile, profile) &&
            ((h.profile.autoPort && profile.autoPort) ||
              (profile.port && h.profile.port === profile.port))),
      )
    )
      throw Error('此服务已连接，请在「添加项目」中选择已有主机')
    const host = createHost(request, {
      ssh: createSSH(),
      store,
      plugins,
      confirm,
      protectedIDs: () => [...hosts].map((h) => h.id),
      checkPort(profile, port) {
        if (
          [...hosts].some(
            (other) =>
              other !== host && other.profile.port === port && sameLogin(other.profile, profile),
          )
        )
          throw Error('此服务已连接，请在「添加项目」中选择已有主机')
      },
      changed(state) {
        if (state.phase === 'idle') hosts.delete(host)
        if (state.phase === 'online') {
          store.opened(state.id, true, state.previousID)
          prune?.()
        }
        if (!closing) status(state)
      },
    })
    hosts.add(host)
    return host
  }
  async function service(data) {
    if (!data.profile) {
      const host = get(data.id)
      if (!host || host.state.route !== data.route) throw Error('连接已变化，请重新选择服务')
      return host.service(data)
    }
    const form = data.profile
    const host = create(
      store.prepare(data.action === 'stop' ? { ...form, startService: false } : form),
    )
    try {
      const result = await host.service(data)
      return host.gateway ? { ...result, id: host.id } : result
    } finally {
      if (!host.gateway && hosts.has(host)) await host.disconnect()
    }
  }
  return {
    get,
    byRoute,
    requireHost,
    service,
    states() {
      const profiles = store.read().profiles
      return [...hosts].map((h) => {
        const profile = profiles.find((p) => p.id === h.id)
        return profile ? { ...h.state, profile } : h.state
      })
    },
    connect(data) {
      const saved = get(data.id)
      if (saved?.state.phase === 'offline') return saved.connect()
      return create(store.prepare(data)).connect()
    },
    async disconnect(id) {
      const host = get(id)
      store.opened(id, false)
      if (!host) return
      await host.disconnect()
    },
    async close() {
      closing = true
      await Promise.allSettled([...hosts].map((h) => h.disconnect()))
    },
  }
}
module.exports = { createConnections }
