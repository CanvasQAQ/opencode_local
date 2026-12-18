'use strict'
// Test-only Electron entry point. Replace SSH before loading the production main.
const { app, dialog, Notification, shell } = require('electron')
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
  app.releaseHistory = resolve
})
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
require('../desktop/main.cjs')
