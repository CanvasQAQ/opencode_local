const {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  session,
  Menu,
  dialog,
  shell,
  Notification,
  nativeTheme,
} = require('electron')
const { randomUUID } = require('node:crypto')
const { stat } = require('node:fs/promises')
const reminders = require('./reminders.cjs')
if (process.platform === 'win32') app.setAppUserModelId('local.chamber.desktop')
const { useExistingUserData } = require('./user-data.cjs')
const path = require('node:path')
const { createConnections } = require('./connections.cjs')
const { createConnectionLog } = require('./connection-log.cjs')
const { createConnectionTests } = require('./connection-test.cjs')
const { ConnectionError } = require('./ssh.cjs')
const { createAgentRuns } = require('./agent-runs.cjs')
const { pluginData } = require('./plugin-data.cjs')
const { createPluginHost } = require('./plugin-host.cjs')
const { createPlugins } = require('./plugins.cjs')
const { createLocalCache } = require('./local-cache.cjs')
const { createStore, sameLogin } = require('./store.cjs')
const { startServer } = require('./server.cjs')
const { checkImage, saveImage } = require('./chat-image.cjs')

// Select one directory for the single-instance lock, profiles, plugins and history.
useExistingUserData(app)

for (const flag of [
  'disable-background-networking',
  'disable-component-update',
  'disable-domain-reliability',
  'disable-sync',
  'disable-breakpad',
  'no-proxy-server',
  'disable-http-cache',
])
  app.commandLine.appendSwitch(flag)
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
let win,
  store,
  local,
  connections,
  connectionLog,
  connectionTests,
  cache,
  closing = false
async function start() {
  // Packaged builds use the native app bundle / executable icon.
  const icon = app.isPackaged
    ? undefined
    : path.join(__dirname, '../assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png')
  if (icon && process.platform === 'darwin') app.dock.setIcon(icon)
  store = createStore(app.getPath('userData'), safeStorage)
  connectionLog = createConnectionLog(app.getPath('userData'), () => {
    if (!closing && win && !win.isDestroyed()) win.webContents.send('connection-log-changed')
  })
  connectionTests = createConnectionTests({
    store,
    diagnosticProfile: (id, connection) => connections.diagnosticProfile(id, connection),
    appVersion: require('../package.json').version,
    log: connectionLog,
  })
  const plugins = createPlugins(app.getPath('userData'), require('../build/bundled-plugins.json'))
  const confirm = (options) => dialog.showMessageBox(win, options)
  function pluginAccess(event) {
    if (!closing && win && !win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send('plugin-access', event)
  }
  const pluginHost = createPluginHost(plugins, pluginAccess)
  connections = createConnections({
    store,
    record: connectionLog.record,
    binaries: require('../build/remote-binaries.json'),
    plugins,
    status: (state) => {
      agents.invalidate(state.id, state.route)
      pluginHost.invalidate()
      if (!win?.isDestroyed()) win?.webContents.send('status', state)
    },
    confirm,
    prune: () => cache?.prune(),
  })
  cache = createLocalCache({ dir: app.getPath('userData'), store, connections })
  const agents = createAgentRuns({ store, connections, cache })
  local = await startServer(
    (route) => connections.byRoute(route)?.gateway,
    plugins.asset,
    plugins.worker,
  )
  const client = session.fromPartition('chamber-isolated', { cache: false })
  const allow = (url) =>
    url.startsWith(local.origin + '/') ||
    url.startsWith(local.origin.replace('http:', 'ws:') + '/api/')
  client.webRequest.onBeforeRequest((req, done) => done({ cancel: !allow(req.url) }))
  client.webRequest.onBeforeSendHeaders((req, done) => {
    if (!allow(req.url) || req.webContentsId !== win?.webContents.id) return done({ cancel: true })
    done({ requestHeaders: { ...req.requestHeaders, 'X-Chamber-Local': local.token } })
  })
  client.setPermissionRequestHandler((_, permission, answer) =>
    answer(permission === 'clipboard-sanitized-write'),
  )
  client.setPermissionCheckHandler((_, permission) => permission === 'clipboard-sanitized-write')
  client.on('will-download', (e) => e.preventDefault())
  // Keep native caption buttons (including Windows Snap and macOS full screen)
  // above web dialogs. The renderer owns the rest of the title bar.
  const mac = process.platform === 'darwin'
  function windowColors() {
    const { theme } = store.read()
    const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
    return {
      color: dark ? '#1d1d1f' : '#ffffff',
      symbolColor: dark ? '#ededee' : '#212124',
    }
  }
  const colors = windowColors()
  win = new BrowserWindow({
    icon,
    width: 1260,
    height: 828,
    minWidth: 880,
    minHeight: 600,
    show: false,
    backgroundColor: colors.color,
    titleBarStyle: 'hidden',
    titleBarOverlay: mac ? true : { ...colors, height: 36 },
    trafficLightPosition: mac ? { x: 14, y: 11 } : undefined,
    webPreferences: {
      session: client,
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
      webviewTag: false,
      devTools: !app.isPackaged,
    },
  })
  function updateWindowColors() {
    const colors = windowColors()
    win.setBackgroundColor(colors.color)
    if (!mac) win.setTitleBarOverlay(colors)
  }
  nativeTheme.on('updated', updateWindowColors)
  win.once('closed', () => nativeTheme.off('updated', updateWindowColors))
  const wc = win.webContents
  const notifications = new Map()
  // Only recent, successfully saved files can be revealed. Never accept a local
  // path from the renderer or expose the user's destination folder to it.
  const savedFiles = new Map()
  function remind(data, withButtons = true) {
    const { id, kind, other, permission } = data
    if (typeof id !== 'string' || id.length > 64) return
    const old = notifications.get(id)
    notifications.delete(id)
    old?.close()
    const group = ['finished', 'updated'].includes(kind)
      ? 'completions'
      : ['saved', 'failed'].includes(kind)
        ? 'downloads'
        : 'requests'
    if (
      !Object.hasOwn(reminders, kind) ||
      !store.read().preferences[group] ||
      (!other && win.isFocused() && !win.isMinimized()) ||
      !Notification.isSupported()
    )
      return
    const approval = kind === 'permission'
    const types = {
      read: '读取文件',
      edit: '编辑文件',
      bash: '执行命令',
      shell: '执行命令',
      external_directory: '访问外部目录',
      webfetch: '访问网页',
      task: '运行子任务',
    }
    const category = approval && Object.hasOwn(types, permission) ? ' · ' + types[permission] : ''
    const note = new Notification({
      title: app.name,
      body: reminders[kind] + category + (approval ? '\n点击查看请求详情' : ''),
      actions:
        approval && withButtons
          ? [
              { type: 'button', text: '允许一次' },
              { type: 'button', text: '拒绝' },
            ]
          : [],
    })
    const clear = () => {
      if (notifications.get(id) === note) notifications.delete(id)
    }
    note.once('failed', () => {
      if (notifications.get(id) !== note) return
      clear()
      if (approval && withButtons && !win.isDestroyed()) remind(data, false)
    })
    note.on('close', (event) => {
      // A Windows banner can time out while its actions remain available in Notification Center.
      if (event?.reason !== 'timedOut') clear()
    })
    if (approval && withButtons)
      note.once('action', (event, index) => {
        const button = event?.actionIndex ?? index
        if (notifications.get(id) !== note || wc.isDestroyed() || (button !== 0 && button !== 1))
          return
        clear()
        wc.send('reminder-click', id, button === 0 ? 'once' : 'reject')
      })
    note.once('click', () => {
      if (win.isDestroyed() || notifications.get(id) !== note) return
      clear()
      wc.send('reminder-click', id)
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
    notifications.set(id, note)
    note.show()
  }
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Neither a CLI turn nor a Worker grant can survive the owning renderer.
  for (const event of ['render-process-gone', 'did-navigate', 'destroyed']) {
    wc.on(event, agents.cancelAll)
    wc.on(event, pluginHost.cancelAll)
  }
  wc.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: agents.busy ? '还有正在运行的命令行会话' : '还有未发送的内容',
      detail:
        (agents.busy ? '退出会中断命令行会话。' : '') +
        '退出后将丢失尚未保存的草稿、附件、队列和未提交的回答。',
      buttons: ['继续编辑', '放弃并退出'],
      cancelId: 0,
      defaultId: 0,
    })
    if (choice === 1) event.preventDefault()
  })
  wc.on('will-navigate', (event) => event.preventDefault())
  wc.on('will-attach-webview', (event) => event.preventDefault())
  wc.on('before-input-event', (event, key) => {
    if (((key.meta || key.control) && key.key.toLowerCase() === 'r') || key.key === 'F5')
      event.preventDefault()
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin'
        ? [{ role: 'appMenu', submenu: [{ role: 'hide' }, { role: 'quit' }] }]
        : []),
      {
        label: '编辑',
        submenu: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].map((role) => ({ role })),
      },
      {
        label: '窗口',
        submenu: ['minimize', 'togglefullscreen', 'close'].map((role) => ({ role })),
      },
    ]),
  )
  win.setMenuBarVisibility(false)
  function currentGateway({ route, directory }) {
    const host = connections.byRoute(route)
    const workspace = host && store.read().profiles.find((p) => p.id === host.id)?.workspace
    if (!workspace?.directory || workspace.directory !== directory)
      throw Error('当前项目已变化，请重新选择文件')
    return host.gateway
  }
  async function destination(name) {
    const result = await dialog.showSaveDialog(win, {
      title: '下载文件',
      defaultPath: path.join(app.getPath('downloads'), name),
    })
    return result.canceled ? null : result.filePath
  }
  wc.on('render-process-gone', () => void connectionTests.close())
  wc.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) void connectionTests.close()
  })
  ipcMain.handle('local', async (event, action, data) => {
    if (
      event.sender !== wc ||
      event.senderFrame !== wc.mainFrame ||
      event.senderFrame.url !== local.origin + '/'
    )
      throw Error('拒绝访问')
    try {
      switch (action) {
        case 'diagnose':
          return await connectionTests.run(data, (report) => {
            if (!closing && !wc.isDestroyed()) wc.send('connection-test-progress', data.id, report)
          })
        case 'cancelDiagnostic':
          return await connectionTests.cancel(data)
        case 'connectionLog':
          return connectionLog.read()
        case 'requestTimeout':
          return connections.requestTimeout(data)
        case 'clearConnectionLog':
          connectionLog.clear()
          return connectionLog.read()
        case 'read': {
          const states = connections.states()
          return {
            ...store.read(),
            agentSessions: store.agentSessions(),
            states,
            state: states[0] || { phase: 'idle' },
          }
        }
        case 'agent': {
          const { runID, id, route, directory, sessionID } = data
          const send = (event) => {
            if (!wc.isDestroyed())
              wc.send('agent-event', { runID, id, route, directory, sessionID }, event)
          }
          try {
            return await agents.handle(data, send)
          } finally {
            // Keep the end marker on the same ordered channel as the deltas.
            // An invoke response can otherwise overtake the final events.
            if (data.action === 'send') send({ type: 'end' })
          }
        }
        case 'cache':
          return await cache.run(data)
        case 'watch': {
          const { route, directory = '', subscription } = data
          const host = connections.requireHost(data)
          if (
            directory &&
            !store
              .read()
              .profiles.find((p) => p.id === host.id)
              ?.workspace.projects.includes(directory)
          )
            throw Error('项目已变化')
          host.gateway.watch(
            directory,
            subscription
              ? (kind, raw) => {
                  if (!wc.isDestroyed()) wc.send('server-event', { route, subscription, kind, raw })
                }
              : null,
          )
          return
        }
        case 'theme':
          store.theme(data)
          return updateWindowColors()
        case 'preference':
          return store.preference(data)
        case 'workspace': {
          const previous = store.read().profiles.find((p) => p.id === data.id)?.workspace.projects
          // A restored host may still be unavailable. Existing directories can
          // be selected or removed offline, but adding a path needs a connection.
          if (
            !previous ||
            (!connections.get(data.id)?.gateway &&
              data.projects.some((dir) => !previous.includes(dir)))
          )
            throw Error('请先连接该主机')
          store.workspace(data.id, data)
          pluginHost.invalidate()
          if (previous.some((p) => !data.projects.includes(p))) {
            agents.invalidate(data.id, connections.get(data.id)?.state.route, data.projects)
            await cache.prune()
          }
          return
        }
        case 'remind':
          return remind(data)
        case 'revealDownload': {
          const target = savedFiles.get(data)
          if (!target || !(await stat(target).catch(() => null))?.isFile())
            return { error: '找不到文件，可能已移动或删除' }
          shell.showItemInFolder(target)
          return { ok: true }
        }
        case 'download':
        case 'saveImage': {
          let target
          const choose = async (suggested) => {
            target = await destination(suggested)
            return target
          }
          const progress = (value) => {
            if (!wc.isDestroyed()) wc.send('download-progress', data.id, value)
          }
          const result =
            action === 'saveImage'
              ? await saveImage(data.filename, data.dataUrl, choose)
              : await currentGateway(data).download(data.directory, data.file, choose, progress)
          if (!result.saved) return result
          const revealId = randomUUID()
          savedFiles.set(revealId, target)
          if (savedFiles.size > 16) savedFiles.delete(savedFiles.keys().next().value)
          return { ...result, name: path.basename(target), revealId }
        }
        case 'previewImage': {
          const active = currentGateway(data)
          const image = await active.previewImage(data.directory, data.file)
          if (active !== currentGateway(data)) throw Error('连接已变化，请重试')
          return image
        }
        case 'checkImage':
          checkImage(data)
          return { ok: true }
        case 'plugin': {
          if (data.action === 'status') return plugins.status()
          if (data.action === 'remote') {
            const active = currentGateway(data)
            const host = connections.requireHost(data)
            return await host.manage(data, {
              profile: host.profile,
              version: host.state.version,
              gateway: active,
              valid: () => host.gateway === active && currentGateway(data) === active,
            })
          }
          if (data.action === 'host-stop') return pluginHost.stop(data.instanceID)
          if (data.action === 'host-answer') return pluginHost.answer(data.token, data.approved)
          if (['settings', 'data', 'host'].includes(data.action)) {
            const lookup = () =>
              plugins.status().find((p) => p.enabled && p.digest && p.digest === data.digest)
            const plugin = lookup()
            const host = connections.get(data.id)
            const gateway = host?.gateway
            const activeProfile = () => {
              if (!gateway || host.gateway !== gateway || !lookup()) return
              if ((data.action !== 'settings' || data.route) && data.route !== host.state.route)
                return
              const profile = store.read().profiles.find((p) => p.id === data.id)
              if (profile?.workspace.directory === data.directory) return profile
            }
            if (plugin && data.action === 'host')
              return await pluginHost.handle(plugin, data, host, activeProfile)
            if (!plugin || !activeProfile()) throw Error('插件、项目或连接已变化，请重试')
            return await pluginData(plugin, data, store, destination, () => !!activeProfile())
          }
          const result = await plugins.manage(data, dialog, win)
          pluginHost.invalidate()
          return result
        }
        case 'forget': {
          if (connections.get(data)) throw Error('请先断开该主机')
          const { profiles } = store.read()
          const removed = profiles.find((p) => p.id === data)
          if (
            removed &&
            !profiles.some((p) => p.id !== data && sameLogin(removed, p)) &&
            plugins.forgetHost(removed)
          ) {
            pluginHost.invalidate()
            pluginAccess({ type: 'grants', plugins: plugins.status() })
          }
          store.forget(data)
          if (typeof data === 'string') connectionLog.clear(data)
          await cache?.prune()
          return store.read()
        }
        case 'service':
          return await connections.service(data)
        case 'connect':
          return await connections.connect(data)
        case 'disconnect':
          return await connections.disconnect(data)
      }
    } catch (error) {
      if (error instanceof ConnectionError) return { error: error.message }
      if (!error.code && /^[\u4e00-\u9fff]/.test(error.message)) return { error: error.message }
      if (action === 'cache') return { error: '本地缓存暂不可用，请检查磁盘空间或清理缓存' }
      if (action === 'agent') return { error: '会话执行失败，请检查连接和远端程序' }
      if (action === 'service')
        return {
          error: /^SSH [\u4e00-\u9fff]/.test(error.message)
            ? error.message
            : '服务操作失败，请检查 SSH 和服务配置',
        }
      if (action === 'plugin' && data?.action === 'remote')
        return { error: '远端插件操作失败，请检查连接后重新检测' }
      if (action === 'plugin' && data?.action === 'host')
        return { error: '主机请求失败，请检查 SSH 连接和远端 Python 3 环境' }
      if (action === 'previewImage' || action === 'checkImage')
        return { error: '图片读取失败，请检查连接和文件' }
      if (action === 'saveImage') return { error: '保存图片失败，请检查本地保存位置' }
      if (action === 'revealDownload') return { error: '无法打开文件所在位置' }
      if (action === 'download') return { error: '下载失败，请检查连接和本地保存位置' }
      return {
        error: error.code ? '无法读写本地设置' : '无法更新连接设置',
      }
    }
  })
  await win.loadURL(local.origin + '/')
  win.show()
}
app.on('window-all-closed', () => app.quit())
if (process.platform !== 'win32') process.on('SIGTERM', () => app.quit())
app.on('will-quit', (event) => {
  if (closing) return
  event.preventDefault()
  closing = true
  Promise.allSettled([connections?.close(), connectionTests?.close(), cache?.close()]).finally(
    () => {
      connectionLog?.flush()
      local?.close()
      setImmediate(() => app.exit(0))
    },
  )
})
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    win?.restore()
    win?.focus()
  })
  app
    .whenReady()
    .then(start)
    .catch(() => {
      dialog.showErrorBox(app.name, '启动失败，请检查本地设置和安装包完整性。')
      app.quit()
    })
}
