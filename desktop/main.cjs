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
const { existsSync } = require('node:fs')
const path = require('node:path')
const { SshConnection } = require('./ssh.cjs')
const { pluginData } = require('./plugin-data.cjs')
const { createPlugins } = require('./plugins.cjs')
const { remoteManager, idle } = require('./remote-plugins.cjs')
const { createStore } = require('./store.cjs')
const { startServer } = require('./server.cjs')
const { createGateway } = require('./gateway.cjs')
const { checkImage, saveImage } = require('./chat-image.cjs')

// Keep existing profiles, plugins and the single-instance lock together on upgrades.
const previousName = 'Chamber Local'
const previousDir = path.join(app.getPath('appData'), previousName)
const userDir = app.getPath('userData')
const hasSettings = (dir) =>
  existsSync(path.join(dir, 'profiles.json')) ||
  existsSync(path.join(dir, 'permission.chamber-plugin')) ||
  existsSync(path.join(dir, 'plugins', 'index.json'))
if (
  userDir === path.join(app.getPath('appData'), app.name) &&
  !hasSettings(userDir) &&
  hasSettings(previousDir)
) {
  app.setPath('userData', previousDir)
  if (process.platform === 'darwin') {
    // Electron chooses the Keychain service for legacy encrypted prefixes before ready.
    const displayName = app.name
    app.setName(previousName)
    app.once('will-finish-launching', () => app.setName(displayName))
  }
}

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
  gateway,
  desired,
  epoch = 0,
  timer,
  attempts = 0,
  serviceBusy = false,
  closing = false
const ssh = new SshConnection()
let state = { phase: 'idle' }
function notify(phase, extra = {}) {
  state = { phase, id: desired?.profile.id, ...extra }
  if (win && !win.isDestroyed()) win.webContents.send('status', state)
}
function closeGateway() {
  gateway?.close()
  gateway = null
}
async function disconnect() {
  ++epoch
  desired = null
  clearTimeout(timer)
  closeGateway()
  notify('idle')
  await ssh.disconnect()
}
function retry() {
  if (!desired || ['stopping', 'stopped', 'restarting', 'starting'].includes(state.phase)) return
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
  connection.port = profile.port = target.port
  delete connection.resume
  if (remember) desired.profile = store.remember(profile)
  else store.service(profile, false)
  gateway = createGateway(target)
  attempts = 0
  notify('online', {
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
    if (mode === 'automatic') return retry()
    const message =
      /[\u4e00-\u9fff]/.test(error.message) && !error.code
        ? error.message
        : '连接失败，请检查主机和本机配置'
    if (mode === 'initial') desired = null
    await ssh.disconnect()
    if (epoch === current) notify(desired ? 'offline' : 'idle', { error: message })
  }
}

async function controlService({ action, id, profile: form, directory }) {
  if (!['start', 'restart', 'stop', 'reload'].includes(action)) throw Error('未知服务操作')
  const active = desired
  if (active ? form || !id || id !== active.profile.id : !form || state.phase !== 'idle')
    throw Error('连接已变化，请重新选择服务')
  const request =
    active || store.prepare(action === 'stop' ? { ...form, startService: false } : form)
  const { connection, profile } = request
  const confirmedPort = connection.port
  if (action !== 'start' && !confirmedPort) throw Error('请先连接服务，或在高级设置中指定服务端口')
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
      if (!current || current !== gateway || !directory || saved?.workspace.directory !== directory)
        throw Error('项目已变化，请重新打开项目')
    }
    check()
    const { response } = await dialog.showMessageBox(win, {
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
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      message: verb + ' OpenCode 服务？',
      detail:
        host + '\n会中断此服务上所有项目的任务和终端，影响其他客户端。服务无响应时将强制结束进程。',
      buttons: ['取消', verb + '服务'],
      defaultId: 0,
      cancelId: 0,
    })
    if (response !== 1 || closing || active !== desired) return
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
    const target = await ssh.connect({ ...connection, startService: true, resume: !!confirmedPort })
    if (current === epoch) connected(target, !active)
  } catch (error) {
    if (current !== epoch) return
    // A failed identity or launcher check can leave the original server alive.
    // Only try to reattach. Never relaunch behind a user's stop request.
    const target =
      wasOnline && !stopped
        ? await ssh.connect({ ...connection, startService: false, resume: true }).catch(() => null)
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
async function start() {
  // Packaged builds use the native app bundle / executable icon.
  const icon = app.isPackaged
    ? undefined
    : path.join(__dirname, '../assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png')
  if (icon && process.platform === 'darwin') app.dock.setIcon(icon)
  store = createStore(app.getPath('userData'), safeStorage)
  const plugins = createPlugins(app.getPath('userData'))
  const manageRemote = remoteManager({
    ssh,
    store,
    plugins,
    confirm: async (options) => (await dialog.showMessageBox(win, options)).response === 1,
  })
  local = await startServer(() => gateway, plugins.asset, plugins.worker)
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
  const { theme } = store.read()
  const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
  win = new BrowserWindow({
    icon,
    width: 1260,
    height: 828,
    minWidth: 880,
    minHeight: 600,
    show: false,
    backgroundColor: dark ? '#1d1d1f' : '#ffffff',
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
    if (
      !Object.hasOwn(reminders, kind) ||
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
  wc.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: '还有未发送的内容',
      detail: '退出后会清除草稿、队列和未发送的询问结果。',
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
  function currentGateway(directory) {
    const workspace = store.read().profiles.find((p) => p.id === desired?.profile.id)?.workspace
    if (!gateway || !workspace?.directory || workspace.directory !== directory)
      throw Error('当前项目已变化，请重新选择文件')
    return gateway
  }
  async function destination(name) {
    const result = await dialog.showSaveDialog(win, {
      title: '下载文件',
      defaultPath: path.join(app.getPath('downloads'), name),
    })
    return result.canceled ? null : result.filePath
  }
  ipcMain.handle('local', async (event, action, data) => {
    if (
      event.sender !== wc ||
      event.senderFrame !== wc.mainFrame ||
      event.senderFrame.url !== local.origin + '/'
    )
      throw Error('拒绝访问')
    try {
      switch (action) {
        case 'read':
          return { ...store.read(), state }
        case 'theme':
          return store.theme(data)
        case 'workspace':
          if (desired && data.id === desired.profile.id) store.workspace(data.id, data)
          return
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
              : await currentGateway(data.directory).download(
                  data.directory,
                  data.file,
                  choose,
                  progress,
                )
          if (!result.saved) return result
          const revealId = randomUUID()
          savedFiles.set(revealId, target)
          if (savedFiles.size > 16) savedFiles.delete(savedFiles.keys().next().value)
          return { ...result, name: path.basename(target), revealId }
        }
        case 'previewImage': {
          const active = currentGateway(data.directory)
          const image = await active.previewImage(data.directory, data.file)
          if (active !== currentGateway(data.directory)) throw Error('连接已变化，请重试')
          return image
        }
        case 'checkImage':
          checkImage(data)
          return { ok: true }
        case 'plugin': {
          if (data.action === 'status') return plugins.status()
          if (data.action === 'remote') {
            const active = currentGateway(data.directory)
            const opened = epoch
            return await manageRemote(data, {
              profile: desired.profile,
              version: state.version,
              gateway: active,
              valid: () =>
                state.phase === 'online' &&
                epoch === opened &&
                desired?.profile.id === data.id &&
                currentGateway(data.directory) === active,
            })
          }
          if (data.action === 'settings' || data.action === 'data') {
            const lookup = () =>
              plugins.status().find((p) => p.enabled && p.digest && p.digest === data.digest)
            const plugin = lookup()
            const valid = () =>
              !!lookup() &&
              state.phase === 'online' &&
              desired?.profile.id === data.id &&
              store.read().profiles.find((p) => p.id === data.id)?.workspace.directory ===
                data.directory
            if (!plugin || !valid()) throw Error('插件或连接已变化，请重新打开设置')
            return await pluginData(plugin, data, store, destination, valid)
          }
          return await plugins.manage(data, dialog, win)
        }
        case 'forget':
          if (desired?.profile.id !== data) store.forget(data)
          return store.read()
        case 'service':
          if (serviceBusy || state.phase === 'connecting')
            return { error: '正在处理服务操作，请稍后重试' }
          serviceBusy = true
          try {
            return await controlService(data)
          } finally {
            serviceBusy = false
          }
        case 'connect': {
          if (state.phase === 'connecting' || serviceBusy) return
          if (state.phase === 'offline' && desired && data.id === desired.profile.id)
            return open('retry')
          const request = store.prepare(data)
          await disconnect()
          desired = request
          attempts = 0
          return open()
        }
        case 'disconnect':
          return disconnect()
      }
    } catch (error) {
      if (!error.code && /^[\u4e00-\u9fff]/.test(error.message)) return { error: error.message }
      if (action === 'service')
        return {
          error: /^SSH [\u4e00-\u9fff]/.test(error.message)
            ? error.message
            : '服务操作失败，请检查 SSH 和服务配置',
        }
      if (action === 'plugin' && data?.action === 'remote')
        return { error: '远端插件操作失败，请检查连接后重新检测' }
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
  disconnect().finally(() => {
    local?.close()
    setImmediate(() => app.exit(0))
  })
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
