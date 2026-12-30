'use strict'

const { randomUUID } = require('node:crypto')
const { SshConnection, ConnectionError } = require('./ssh.cjs')
const { createGateway } = require('./gateway.cjs')
const { isSafeRequest, requestInfo, diagnosis } = require('./gateway-diagnostics.cjs')
const { remoteManager, idle } = require('./remote-plugins.cjs')
const { sameLogin, ProfileError } = require('./store.cjs')

const progress = {
  config: '检查本机 SSH 配置',
  discovery: '通过 SSH 查找远端正在运行的 OpenCode 服务',
  tunnel: '建立 SSH 端口转发',
  health: 'SSH 隧道已建立，正在查询 OpenCode 是否就绪',
  launch: '启动远端 OpenCode 服务',
  monitor: '开始监测服务状态',
  stop: '停止前核对监听端口的程序和所属账号',
}
function duplicate(host) {
  const message = {
    online: '此服务已连接，请在「添加项目」中选择已有主机',
    offline: '已有相同的离线连接，请在「设置 → 主机」中重试，或先断开原连接。',
    stopped: '此服务已停止，请在「设置 → 主机」中启动，或先断开原连接。',
  }[host.state.phase]
  return new ConnectionError('DUPLICATE_SERVICE', message || '正在处理同一主机的连接，请稍后重试。')
}
const needsAttention = new Set([
  'SSH_KEY_CHANGED',
  'SSH_HOST_KEY',
  'SSH_AUTH_LIMIT',
  'SSH_AUTH',
  'SSH_CONFIG',
  'SSH_MISSING',
  'SSH_KEY',
  'SSH_EXTRA_FORWARD',
  'HEALTH_AUTH',
  'HEALTH_VERSION',
  'DISCOVERY_MULTIPLE',
  'DISCOVERY_MANAGED_MISMATCH',
  'DUPLICATE_SERVICE',
  'LAUNCH_MISSING',
  'SERVICE_MOVED',
  'ENOSPC',
  'EDQUOT',
  'EACCES',
  'EROFS',
])
const serviceIssue = (message) => new ConnectionError('SERVICE_CHECK', message, 'service')

function failure(error) {
  if (error instanceof ConnectionError) return error
  if (error instanceof ProfileError) return new ConnectionError('INVALID_PROFILE', error.message)
  if (['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'EISDIR'].includes(error?.code)) {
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
  { ssh, createSSH, store, plugins, confirm, changed, protectedIDs, checkPort, canLaunch, record },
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
    control,
    confirmingTarget,
    launched = false,
    disposed = false,
    serviceBusy = false,
    epoch = 0,
    attempts = 0
  let state = { phase: 'idle', id: request.profile.id }
  let port = request.profile.port
  let opening = []
  let step
  function log({
    stage,
    message,
    reason,
    request: operation,
    status,
    scheme,
    durationMs,
    detail,
    hint,
    exitCode,
    port: checkedPort,
  }) {
    if (disposed) return
    const { id, sshPort } = desired?.profile || request.profile
    if (
      reason &&
      step?.stage === stage &&
      ['config', 'discovery', 'stop', 'tunnel'].includes(stage)
    )
      durationMs ??= Math.round(performance.now() - step.start)
    const item = record({
      id,
      sshPort,
      port: checkedPort ?? port,
      stage,
      message,
      reason,
      request: operation,
      status,
      scheme,
      durationMs,
      detail,
      hint,
      exitCode,
    })
    if (item && opening) opening.push(item)
  }
  ssh.on('diagnostic', log)
  function progressChanged(event) {
    if (disposed || !Object.hasOwn(progress, event.stage)) return
    if (event.port) port = event.port
    const { stage } = event
    if (stage === 'launch') launched = true
    const start = performance.now()
    let message = progress[stage]
    if (stage === 'health' && step?.stage === 'tunnel') {
      const elapsed = Math.round(start - step.start)
      const time = elapsed < 1000 ? elapsed + ' ms' : Number((elapsed / 1000).toFixed(1)) + ' 秒'
      message = 'SSH 隧道已建立（用时 ' + time + '），正在查询 OpenCode 是否就绪'
    } else if (stage === 'health' && step?.stage === 'launch') {
      message = '已请求启动 OpenCode，正在查询服务是否就绪'
    }
    step = { stage, start }
    log({ stage, message, request: stage === 'health' ? 'GET /global/health' : undefined })
  }
  ssh.on('stage', progressChanged)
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
    await Promise.all([ssh.disconnect(), control?.ssh.disconnect()])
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
    if (needsAttention.has(cause.reason)) {
      log({ stage: 'retry', message: '已暂停自动重连，请核对连接设置后重试' })
      notify('offline', { error: cause.message })
      return
    }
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
  ssh.on('offline', (error) => {
    if (disposed) return
    if (confirmingTarget) {
      confirmingTarget.error = failure(error)
      return
    }
    // A service command owns recovery until its outcome is known. Never race
    // the operator's stop request with a monitor-triggered automatic launch.
    if (control && gateway) {
      log(failure(error))
      closeGateway()
      notify(control.phase)
      return
    }
    if (gateway) retry(error)
  })
  function connected(target, remember) {
    const { profile, connection } = desired
    checkPort(profile, target.port)
    const next = { ...profile, port: target.port }
    if (remember) {
      desired.profile = store.remember(next, protectedIDs())
      // Switching from a pinned port to discovery can create a new profile.
      // Only the events for this opening follow it, never the old history.
      if (desired.profile.id !== profile.id)
        for (const item of opening) item.id = desired.profile.id
      opening = null
    } else {
      store.service(next, false)
      desired.profile = next
    }
    connection.port = target.port
    delete connection.resume
    port = target.port
    gateway = createGateway({ ...target, report: log })
    route = randomUUID()
    attempts = 0
    launched = false
    notify('online', {
      route,
      version: target.version,
      profile: store.read().profiles.find((p) => p.id === desired.profile.id),
    })
    const version = /^v?1\.\d{1,6}\.\d{1,6}\b/.exec(target.version)?.[0]
    log({
      stage: 'connection',
      message: '已连接 OpenCode' + (version ? ' ' + version : ''),
      request: 'GET /global/health',
      durationMs: target.healthMs,
    })
  }
  function retryProfile(connection) {
    return {
      ...connection,
      resume:
        connection.autoPort && desired?.connection.resume !== true && connection.resume !== true
          ? 'managed'
          : true,
    }
  }
  async function open(mode = 'initial', restore = false) {
    const current = ++epoch
    const connection =
      mode === 'initial' ? { ...desired.connection } : retryProfile(desired.connection)
    if (!canLaunch(connection)) connection.startService = false
    if (mode === 'automatic' && launched) connection.startService = false
    if (mode !== 'automatic') launched = false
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
      const target = await ssh.connect(connection)
      if (epoch !== current) return
      if (connection.resume && target.port !== connection.port) {
        checkPort(desired.profile, target.port)
        const message =
          '原端口 ' + connection.port + ' 不可用，在端口 ' + target.port + ' 找到了另一个托管服务。'
        if (mode === 'automatic' || restore || connection.resume !== 'managed')
          throw new ConnectionError(
            'SERVICE_MOVED',
            message + '点击「重试」确认是否切换。',
            'discovery',
          )
        const pending = {}
        confirmingTarget = pending
        try {
          const { response } = await confirm({
            type: 'question',
            message: '连接到端口 ' + target.port + '？',
            detail: message + '切换后会用该服务重新打开当前工作区。',
            buttons: ['取消', '切换服务'],
            defaultId: 0,
            cancelId: 0,
          })
          if (current !== epoch) return
          if (pending.error) throw pending.error
          if (response !== 1)
            throw new ConnectionError(
              'SERVICE_MOVED',
              '已取消切换，保留原端口 ' + connection.port + '。',
              'discovery',
            )
        } finally {
          confirmingTarget = undefined
        }
      }
      connected(target, mode === 'initial')
    } catch (error) {
      if (epoch !== current) return
      closeGateway()
      const cause = failure(error)
      if (mode !== 'automatic') log(cause)
      if (mode === 'initial') desired = null
      await ssh.disconnect()
      if (epoch === current) {
        if (mode === 'automatic') return retry(cause)
        notify(desired ? 'offline' : 'idle', { error: cause.message })
        return { error: cause.message, logID: state.id }
      }
    }
  }

  async function stopRemote(connection, phase) {
    // stopService owns its transport. Running it on the live transport would
    // tear down the tunnel and every event stream before the first check.
    const command = createSSH()
    control = { ssh: command, phase }
    command.on('stage', progressChanged)
    try {
      await command.stopService(connection, phase === 'restarting')
    } finally {
      command.off('stage', progressChanged)
      control = null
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
    if (action === 'start' && !confirmedPort && !canLaunch(connection))
      throw serviceIssue('默认端口已有连接或停止记录，请选择原主机启动服务，或指定其他端口。')
    if (action !== 'stop' && connection.prefixUnavailable)
      throw serviceIssue('无法读取以前的启动前缀，请重新填写')
    const previous = state
    let undoStop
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
      if (state !== previous || connection.port !== confirmedPort)
        throw serviceIssue('连接已变化，请重新确认服务和端口')
      if (action === 'stop') undoStop = store.beginStop(profile)
    }
    // Invalidate pending retries before touching the old tunnel. Retain the
    // workspace while offline and never persist the one-off start override.
    const current = ++epoch
    clearTimeout(timer)
    const wasOnline = previous.phase === 'online'
    desired = request
    log({
      stage: 'service',
      message: { start: '启动服务', restart: '重启服务', stop: '停止服务' }[action],
    })
    const phase = { start: 'starting', restart: 'restarting', stop: 'stopping' }[action]
    const detach = async () => {
      closeGateway()
      if (state.phase !== phase) notify(phase)
      await ssh.disconnect()
    }
    if (!wasOnline) notify(phase)
    let stopped = false
    try {
      if (action !== 'start') {
        await stopRemote(connection, phase)
        if (current !== epoch) return
        stopped = true
        connection.resume = true
        await detach()
        if (current !== epoch) return
        if (action === 'stop') {
          try {
            store.service(profile, true)
          } catch (err) {
            // The persisted pending flag still prevents accidental startup.
            log(failure(err))
          }
          if (!active) desired = null
          notify(active ? 'stopped' : 'idle')
          log({ stage: 'service', message: '服务已停止' })
          return { stopped: true }
        }
        log({ stage: 'service', message: '原服务已停止，正在原端口启动并检查服务' })
      }
      const target = await ssh.connect({
        ...connection,
        startService: true,
        resume: !!confirmedPort,
      })
      if (current !== epoch) return
      if (confirmedPort && target.port !== confirmedPort)
        throw serviceIssue('服务端口已变化，未切换工作区，请核对原端口。')
      connected(target, !active)
    } catch (error) {
      if (current !== epoch) return
      let cause = failure(error)
      log(cause)
      const unsent = cause.stopUnsent
      if (unsent) {
        try {
          undoStop?.()
        } catch (err) {
          cause = failure(err)
          log(cause)
        }
        if (wasOnline && gateway) {
          log({ stage: 'service', message: '未发送停止请求，原连接已保留' })
          return { error: cause.message, logID: state.id }
        }
      }
      // A missing acknowledgement can mean a signal was already sent. Never
      // relaunch after an uncertain stop, including on the next app startup.
      await detach()
      if (current !== epoch) return
      const uncertainStop = action === 'stop' && !unsent
      if (wasOnline && !stopped && !uncertainStop) {
        log({ stage: 'service', message: '正在尝试恢复原有连接，不会启动新服务' })
        try {
          const target = await ssh.connect({ ...connection, startService: false, resume: true })
          if (current !== epoch) return
          connected(target, false)
          return { error: cause.message, logID: state.id }
        } catch (err) {
          if (current !== epoch) return
          log(failure(err))
          await ssh.disconnect()
          if (current !== epoch) return
        }
      }
      if (uncertainStop) {
        connection.resume = true
        log({ stage: 'service', message: '停止结果未确认，已暂停自动启动，请先检查原端口' })
      }
      if (!active) desired = null
      const failedPhase = previous.phase === 'stopped' || uncertainStop ? 'stopped' : 'offline'
      const message = uncertainStop
        ? cause.message + ' 停止结果未确认，已暂停自动启动。'
        : cause.message
      notify(active ? failedPhase : 'idle', {
        error: message,
        ...(uncertainStop && { profile: store.read().profiles.find((p) => p.id === profile.id) }),
      })
      return { error: message, logID: state.id }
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
      return serviceBusy || state.phase === 'connecting' || state.phase === 'reconnecting'
    },
    retryProfile,
    manage,
    hostRequest(request, signal) {
      if (!gateway || disposed || serviceBusy) throw Error('主机连接暂不可用')
      return ssh.hostRequest(request, signal)
    },
    async runAgent(request, onLine, signal) {
      try {
        return await ssh.runAgent(request, onLine, signal)
      } catch (error) {
        if (error instanceof ConnectionError && !signal.aborted && !disposed)
          log({
            stage: 'agent',
            reason: error.reason,
            message: error.message,
            exitCode: error.exitCode,
          })
        throw error
      }
    },
    disconnect,
    async connect(restore = false) {
      if (disposed || this.busy) throw Error('正在处理连接，请稍后重试')
      const retrying = !!desired
      desired ??= request
      const result = await open(retrying ? 'retry' : 'initial', restore)
      return result || (disposed ? { cancelled: true } : { id: state.id })
    },
    async service(data) {
      if (disposed || this.busy) throw Error('正在处理服务操作，请稍后重试')
      serviceBusy = true
      try {
        return await controlService(data, request)
      } catch (error) {
        const cause = failure(error)
        log(cause)
        return { error: cause.message, logID: state.id }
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
  createSSH = () => new SshConnection({ binaries, connectionTimeout: store.connectionTimeout }),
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
    const existing = [...hosts].find(
      (h) =>
        h.id === profile.id ||
        (sameLogin(h.profile, profile) &&
          ((h.profile.autoPort && profile.autoPort) ||
            (profile.port && h.profile.port === profile.port))),
    )
    if (existing) throw duplicate(existing)
    const host = createHost(request, {
      ssh: createSSH(),
      createSSH,
      record,
      store,
      plugins,
      confirm,
      protectedIDs: () => [...hosts].map((h) => h.id),
      canLaunch(connection) {
        // Automatic discovery may not know the final port yet. Do not start
        // on top of a reserved or intentionally stopped endpoint.
        const port = connection.port || 4096
        const matches = (p) => Number(p.port) === port && sameLogin(p, connection)
        return (
          ![...hosts].some((other) => other !== host && matches(other.profile)) &&
          !store.read().profiles.some((p) => p.stopped && matches(p))
        )
      },
      checkPort(profile, port) {
        const conflict = [...hosts].find(
          (other) =>
            other !== host && other.profile.port === port && sameLogin(other.profile, profile),
        )
        if (conflict) throw duplicate(conflict)
      },
      changed(state) {
        if (state.phase === 'idle') hosts.delete(host)
        if (state.phase === 'online') {
          try {
            store.opened(state.id, true, state.previousID)
          } catch (error) {
            const cause = failure(error)
            record({
              id: state.id,
              stage: 'connection',
              reason: cause.reason,
              message: cause.message,
            })
          }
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
    if (!service) return host.connect(form.restore === true)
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
    diagnosticProfile(id, connection) {
      const host = get(id)
      if (
        host &&
        ['offline', 'reconnecting'].includes(host.state.phase) &&
        sameLogin(host.profile, connection) &&
        host.profile.port === connection.port
      )
        return host.retryProfile(connection)
      return connection
    },
    requestTimeout({ route, request, durationMs }) {
      const host = byRoute(route)
      if (!host || !isSafeRequest(request) || !Number.isSafeInteger(durationMs) || durationMs < 0)
        return
      const info = requestInfo(...request.split(' '))
      const { id, port, sshPort } = host.profile
      record({
        id,
        port,
        sshPort,
        stage: 'request',
        request,
        durationMs,
        ...diagnosis(info, 'ETIMEDOUT'),
      })
    },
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
      if (saved?.state.phase === 'offline') {
        // An edited form still carries the original ID. Only resume the same
        // login and service, leaving the old workspace intact for other targets.
        const { port, autoPort } = data
        const samePort =
          autoPort === true || port == null || port === '' || Number(port) === saved.profile.port
        if (Object.keys(data).length === 1 || (sameLogin(saved.profile, data) && samePort))
          return saved.connect()
      }
      return openProfile(data)
    },
    async disconnect(id) {
      const host = get(id)
      try {
        store.opened(id, false)
      } finally {
        await host?.disconnect()
      }
    },
    async close() {
      closing = true
      await Promise.allSettled([...hosts].map((h) => h.disconnect()))
    },
  }
}
module.exports = { createConnections }
