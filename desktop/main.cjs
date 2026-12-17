const { app, BrowserWindow, ipcMain, safeStorage, session, Menu, dialog } = require('electron')
const { existsSync } = require('node:fs')
const path = require('node:path')
const { SshConnection } = require('./ssh.cjs')
const { pluginData } = require('./plugin-data.cjs')
const { createPlugins } = require('./plugins.cjs')
const { remoteManager } = require('./remote-plugins.cjs')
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
  closeGateway()
  if (!desired) return
  clearTimeout(timer)
  if (++attempts > 4) {
    notify('offline', { error: '连接中断，请检查网络后重试' })
    return
  }
  notify('reconnecting', { attempts })
  timer = setTimeout(() => open(true), Math.min(1000 * 2 ** (attempts - 1), 8000))
}
ssh.on('offline', retry)
async function open(recovery = false) {
  const current = ++epoch
  const { profile, connection } = desired
  if (!recovery) notify('connecting')
  try {
    const target = await ssh.connect(connection)
    if (epoch !== current) return
    if (!recovery) store.remember(profile)
    gateway = createGateway(target)
    attempts = 0
    notify('online', {
      version: target.version,
      profile: store.read().profiles.find((p) => p.id === profile.id),
    })
  } catch (error) {
    if (epoch !== current) return
    if (recovery) return retry()
    const message =
      /[\u4e00-\u9fff]/.test(error.message) && !error.code
        ? error.message
        : '连接失败，请检查主机和本机配置'
    desired = null
    await ssh.disconnect()
    if (epoch === current) notify('idle', { error: message })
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
  win = new BrowserWindow({
    icon,
    width: 1260,
    height: 828,
    minWidth: 880,
    minHeight: 600,
    show: false,
    backgroundColor: '#f8f8f7',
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
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: '有尚未发送的草稿或队列',
      detail: '退出后这些内容会被清除。',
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
        case 'download':
          return await currentGateway(data.directory).download(
            data.directory,
            data.file,
            destination,
          )
        case 'previewImage': {
          const active = currentGateway(data.directory)
          const image = await active.previewImage(data.directory, data.file)
          if (active !== currentGateway(data.directory)) throw Error('连接已变化，请重试')
          return image
        }
        case 'saveImage':
          return await saveImage(data.filename, data.dataUrl, destination)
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
        case 'connect': {
          if (state.phase === 'connecting') return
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
      if (action === 'plugin' && data?.action === 'remote')
        return { error: '远端插件操作失败，请检查连接后重新检测' }
      if (action === 'previewImage' || action === 'checkImage')
        return { error: '图片读取失败，请检查连接和文件' }
      if (action === 'saveImage') return { error: '保存图片失败，请检查本地保存位置' }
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
