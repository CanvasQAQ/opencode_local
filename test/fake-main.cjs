'use strict'
// Test-only Electron entry point. Replace SSH before loading the production main.
const { app, dialog, Notification, shell } = require('electron')

// The real window starts hidden. Keep it that way even on a notification click.
// Playwright still drives Chromium's focus, animation frames and screenshots.
if (process.env.CHAMBER_TEST_SHOW !== '1') {
  if (process.platform === 'darwin') app.setActivationPolicy('accessory')
  app.on('browser-window-created', (_, win) => {
    win.setSkipTaskbar(true)
    win.setFocusable(false)
    win.webContents.setBackgroundThrottling(false)
    win.show = win.showInactive = win.focus = () => {}
    win.on('show', () => {
      throw Error('Unexpected visible test window')
    })
  })
  // A missing fixture should fail the test instead of asking someone at the desktop.
  for (const method of ['showMessageBox', 'showOpenDialog', 'showSaveDialog']) {
    dialog[method] = async () => {
      throw Error('Missing test dialog fixture: ' + method)
    }
  }
  dialog.showErrorBox = (title, message) => console.error(title, message)
}
shell.showItemInFolder = (target) => {
  app.revealedFile = target
}
// Keep UI tests out of the desktop notification center.
Notification.isSupported = () => true
Notification.prototype.show = function () {
  app.lastNotification = this
}
Notification.prototype.close = function () {
  this.emit('close')
}
dialog.showMessageBoxSync = () => 1
const { EventEmitter } = require('node:events')
const { spawn } = require('node:child_process')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { startFixture } = require('./fixture.cjs')
const { ConnectionError } = require('../desktop/ssh.cjs')

app.setPath('userData', process.env.CHAMBER_TEST_DATA)
app.olderPage = new Promise((resolve) => {
  app.releaseHistory = () => {
    resolve()
    app.olderPage = null
  }
})
app.fixtures = new Map()
if (process.env.CHAMBER_TEST_RESTORE === '1') {
  app.connectGate = new Promise((resolve) => {
    app.releaseConnection = resolve
  })
}
class SshConnection extends EventEmitter {
  runAgent({ directory, argv, inspect }, onLine, signal) {
    if (argv[0] !== 'cursor-agent') throw Error('Unexpected CLI')
    signal.throwIfAborted()
    const key = inspect ? 'agentProbes' : 'agentCalls'
    app[key] ??= []
    app[key].push({ host: this.host, directory, argv })
    return new Promise((resolve, reject) => {
      const cwd = app.getPath('userData')
      const child = spawn(
        process.env.CHAMBER_TEST_NODE,
        [path.join(__dirname, 'mock-cursor-agent.cjs'), ...argv.slice(1)],
        {
          cwd,
          env: {
            ...process.env,
            MOCK_CURSOR_DIR: cwd,
            MOCK_CURSOR_HOST: this.host,
            MOCK_CURSOR_PROFILE: app.cursorProfile || '',
          },
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        },
      )
      const stop = () => child.kill()
      signal.addEventListener('abort', stop, { once: true })
      app.once('will-quit', stop)
      createInterface({ input: child.stdout }).on('line', onLine)
      child.once('error', reject)
      child.once('close', (code) => {
        signal.removeEventListener('abort', stop)
        app.removeListener('will-quit', stop)
        resolve(code)
      })
    })
  }
  async stopService(connection, restart) {
    app.stopCalls ??= []
    app.stopCalls.push({ ...connection, restart })
    await new Promise((resolve) => setTimeout(resolve, 80))
    if (app.stopError) throw new ConnectionError('STOP_FAILED', app.stopError, 'stop')
    app.stopped = true
    app.testSkill = 'after-start'
  }
  async pluginFile(request) {
    return this.fixture.pluginFile(request)
  }
  async connect(connection) {
    this.host = connection.host
    app.lastConnection = { ...connection }
    this.emit('stage', { stage: 'config' })
    if (app.connectGate) await app.connectGate
    this.emit('stage', { stage: 'tunnel', port: connection.port })
    if (connection.host === 'unavailable.example')
      throw new ConnectionError('SSH_REFUSED', '测试主机不可用', 'tunnel')
    this.emit('stage', { stage: 'health', port: connection.port })
    if (app.stopped && !connection.startService)
      throw new ConnectionError('SERVICE_UNAVAILABLE', '服务尚未启动', 'health')
    app.stopped = false
    const fixture =
      this.fixture ||
      (await startFixture({
        pauseDownload: () => app.downloadGate,
        chunkedDownload: () => app.chunkedDownload,
        pauseHistory: () => app.olderPage,
        skill: () => app.testSkill,
      }))
    app.fixtures.set(connection.host, { fixture, drop: () => this.emit('offline') })
    app.requests = fixture.requests
    app.setTodos = fixture.setTodos
    app.testDrop = () => this.emit('offline')
    this.fixture = fixture
    return {
      origin: fixture.origin,
      headers: {},
      version: '1.19.6',
      port: app.testServicePort ?? connection.port ?? 4096,
    }
  }
  async disconnect() {
    this.fixture?.close()
    this.fixture = null
  }
}
const file = require.resolve('../desktop/ssh.cjs')
require.cache[file].exports = { SshConnection, ConnectionError }
// Match packaged worker resolution while keeping the SSH fixture outside ASAR.
if (process.env.CHAMBER_TEST_ASAR) {
  const source = require.resolve('../desktop/local-cache.cjs')
  const entry = require('node:path').join(process.env.CHAMBER_TEST_ASAR, 'local-cache.cjs')
  require.cache[source] = { id: entry, filename: entry, loaded: true, exports: require(entry) }
}
require('../desktop/main.cjs')
