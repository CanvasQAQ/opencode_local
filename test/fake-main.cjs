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
const { startFixture } = require('./fixture.cjs')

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
  async stopService(connection, restart) {
    app.stopCalls ??= []
    app.stopCalls.push({ ...connection, restart })
    await new Promise((resolve) => setTimeout(resolve, 80))
    if (app.stopError) throw Error(app.stopError)
    app.stopped = true
    app.testSkill = 'after-start'
  }
  async pluginFile(request) {
    return this.fixture.pluginFile(request)
  }
  async connect(connection) {
    app.lastConnection = { ...connection }
    if (app.connectGate) await app.connectGate
    if (connection.host === 'unavailable.example') throw Error('测试主机不可用')
    if (app.stopped && !connection.startService) throw Error('服务尚未启动')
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
require.cache[file] = { id: file, filename: file, loaded: true, exports: { SshConnection } }
// Match packaged worker resolution while keeping the SSH fixture outside ASAR.
if (process.env.CHAMBER_TEST_ASAR) {
  const source = require.resolve('../desktop/local-cache.cjs')
  const entry = require('node:path').join(process.env.CHAMBER_TEST_ASAR, 'local-cache.cjs')
  require.cache[source] = { id: entry, filename: entry, loaded: true, exports: require(entry) }
}
require('../desktop/main.cjs')
