'use strict'

const { randomUUID } = require('node:crypto')
const { SshConnection, ConnectionError } = require('./ssh.cjs')
const { createGateway } = require('./gateway.cjs')
const { remoteManager, idle } = require('./remote-plugins.cjs')
const { sameLogin, ProfileError } = require('./store.cjs')

const progress = {
  config: '检查本机 SSH 配置',
  discovery: '查找远端 OpenCode 服务',
  tunnel: '建立 SSH 端口转发',
  health: '验证 OpenCode 健康状态',
  launch: '启动远端 OpenCode 服务',
  monitor: '开始监测服务状态',
  stop: '核实并停止远端服务',
}
const duplicate = () =>
  new ConnectionError('DUPLICATE_SERVICE', '此服务已连接，请在「添加项目」中选择已有主机')
const serviceIssue = (message) => new ConnectionError('SERVICE_CHECK', message, 'service')

function failure(error) {
  if (error instanceof ConnectionError) return error
  if (error instanceof ProfileError) return new ConnectionError('INVALID_PROFILE', error.message)
  if (['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT'].includes(error?.code)) {
    const full = ['ENOSPC', 'EDQUOT'].includes(error.code)
    return new ConnectionError(
      error.code,
      full
        ? '本机磁盘空间不足，无法保存连接设置'
        : '无法保存连接设置，请检查应用数据目录的写入权限',
    )
  }
  return new ConnectionError('CONNECTION_FAILED', '连接失败，未能确定原因', 'connection')
}

// Every tunnel owns its retry timer, service lock and revocable gateway route.
// A profile ID identifies a workspace across restarts, never a live socket.
function createHost(
  request,
  { ssh, store, plugins, confirm, changed, protectedIDs, checkPort, record },
) {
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
  let port = request.profile.port
  let opening = []
  function log({ stage, message, reason }) {
    const { id, sshPort } = request.profile
    const item = record({ id, sshPort, port, stage, message, reason })
    if (item && opening) opening.push(item)
  }
  ssh.on('stage', (event) => {
    if (disposed || !Object.hasOwn(progress, event.stage)) return
    if (event.port) port = event.port
    log({ stage: event.stage, message: progress[event.stage] })
  })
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
    if (desired)
      log({
        stage: 'connection',
        message: state.phase === 'connecting' ? '已取消连接' : '已断开连接',
      })
    disposed = true
    ++epoch
    desired = null
    clearTimeout(timer)
    closeGateway()
    notify('idle')
    await ssh.disconnect()
  }
  function retry(error) {
    if (
      disposed ||
      !desired ||
      ['stopping', 'stopped', 'restarting', 'starting'].includes(state.phase)
    )
      return
    closeGateway()
    clearTimeout(timer)
    const cause = error
      ? failure(error)
      : new ConnectionError('DISCONNECTED', '连接中断', 'connection')
    log(cause)
    if (++attempts > 4) {
      log({ stage: 'retry', message: '已停止自动重连' })
      notify('offline', { error: '自动重连 4 次均失败。' + cause.message })
      return
    }
    const delay = 2 ** (attempts - 1)
    log({ stage: 'retry', message: delay + ' 秒后进行第 ' + attempts + ' 次自动重连' })
    notify('reconnecting', { attempts, cause: error && cause.message })
    timer = setTimeout(() => open('automatic'), delay * 1000)
  }
  ssh.on('offline', retry)
  function connected(target, remember) {
    const { profile, connection } = desired
    checkPort(profile, target.port)
    connection.port = profile.port = target.port
    delete connection.resume
    if (remember) {
      desired.profile = store.remember(profile, protectedIDs())
      // Switching from a pinned port to discovery can create a new profile.
      // Only the events for this opening follow it, never the old history.
      if (desired.profile.id !== profile.id)
        for (const item of opening) item.id = desired.profile.id
      opening = null
    } else store.service(profile, false)
    port = target.port
    gateway = createGateway({ ...target, report: log })
    route = randomUUID()
    attempts = 0
    notify('online', {
      route,
      version: target.version,
      profile: store.read().profiles.find((p) => p.id === desired.profile.id),
    })
    const version = /^v?1\.\d{1,6}\.\d{1,6}\b/.exec(target.version)?.[0]
    log({ stage: 'connection', message: '已连接 OpenCode' + (version ? ' ' + version : '') })
  }
  async function open(mode = 'initial') {
    const current = ++epoch
    const { connection } = desired
    port = connection.port
    log({
      stage: 'connection',
      message:
        (mode === 'automatic' ? '第 ' + attempts + ' 次自动重连' : '开始连接') +
        (connection.autoPort ? '，自动选择服务端口' : '，使用指定服务端口') +
        (connection.startService ? '，允许自动启动' : '，仅连接已有服务'),
    })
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
      if (mode === 'automatic') return retry(error)
      const cause = failure(error)
      log(cause)
      if (mode === 'initial') desired = null
      await ssh.disconnect()
      if (epoch === current) {
        notify(desired ? 'offline' : 'idle', { error: cause.message })
        return { error: cause.message, logID: state.id }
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
      throw serviceIssue('请先连接服务，或在高级设置中指定服务端口')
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
          throw serviceIssue('项目已变化，请重新打开项目')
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
      log({ stage: 'service', message: '重新加载当前项目' })
      const call = (path) => {
        check()
        return current.pluginRequest(directory, path).catch(() => {
          throw serviceIssue('项目重新加载失败，请检查服务状态')
        })
      }
      if ((await call('/path'))?.directory !== directory) throw serviceIssue('服务端项目路径已变化')
      await idle(call, serviceIssue)
      if ((await call('/instance/dispose')) !== true) throw serviceIssue('服务端未能重新加载项目')
      check()
      log({ stage: 'service', message: '项目已重新加载' })
      return { reloaded: true }
    }
    if (action === 'start' && state.phase === 'online') return
    if (action !== 'stop' && connection.prefixUnavailable)
      throw serviceIssue('无法读取以前的启动前缀，请重新填写')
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
      if (connection.port !== confirmedPort) throw serviceIssue('服务端口已变化，请重新确认')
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
    log({
      stage: 'service',
      message: { start: '启动服务', restart: '重启服务', stop: '停止服务' }[action],
    })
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
          log({ stage: 'service', message: '服务已停止' })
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
      const cause = failure(error)
      log(cause)
      // A failed identity or launcher check can leave the original server alive.
      // Only try to reattach. Never relaunch behind a user's stop request.
      const target =
        wasOnline && !stopped
          ? await ssh.connect({ ...connection, startService: false, resume: true }).catch((err) => {
              if (current === epoch) log(failure(err))
              return null
            })
          : null
      if (current !== epoch) return
      if (target) connected(target, false)
      else {
        if (!active) desired = null
        notify(active ? 'offline' : 'idle')
      }
      return { error: cause.message, logID: state.id }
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
    async runAgent(request, onLine, signal) {
      try {
        return await ssh.runAgent(request, onLine, signal)
      } catch (error) {
        if (error instanceof ConnectionError && !signal.aborted && !disposed)
          log({ stage: 'agent', reason: error.reason, message: error.message })
        throw error
      }
    },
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
      } catch (error) {
        if (!(error instanceof ConnectionError)) throw error
        log(error)
        return { error: error.message, logID: state.id }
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
  record = () => {},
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
      throw duplicate()
    const host = createHost(request, {
      ssh: createSSH(),
      record,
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
          throw duplicate()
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
  async function openProfile(form, service) {
    let request, host
    try {
      request = store.prepare(service?.action === 'stop' ? { ...form, startService: false } : form)
      host = create(request)
    } catch (error) {
      if (!(error instanceof ConnectionError || error instanceof ProfileError)) throw error
      const cause = failure(error)
      const id =
        request?.profile.id ||
        store.read().profiles.find((p) => p.id === form.id && sameLogin(p, form))?.id ||
        randomUUID()
      record({ id, stage: cause.stage, reason: cause.reason, message: cause.message })
      return { error: cause.message, logID: id }
    }
    if (!service) return host.connect()
    try {
      const result = await host.service(service)
      return host.gateway ? { ...result, id: host.id } : result
    } finally {
      if (!host.gateway && hosts.has(host)) await host.disconnect()
    }
  }
  return {
    get,
    byRoute,
    requireHost,
    async service(data) {
      if (data.profile) return openProfile(data.profile, data)
      const host = get(data.id)
      if (!host || host.state.route !== data.route) throw Error('连接已变化，请重新选择服务')
      return host.service(data)
    },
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
      return openProfile(data)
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
