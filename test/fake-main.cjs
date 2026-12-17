'use strict'
// Test-only Electron entry point. Replace SSH before loading the production main.
const { app, dialog, Notification } = require('electron')
// Keep UI tests out of the desktop notification center.
Notification.isSupported = () => true
Notification.prototype.show = function () {
  app.lastNotification = this
}
Notification.prototype.close = function () {
  this.emit('close')
}
dialog.showMessageBoxSync=()=>1
const { EventEmitter } = require('node:events')
const { startFixture } = require('./fixture.cjs')

app.setPath('userData', process.env.CHAMBER_TEST_DATA)
class SshConnection extends EventEmitter {
  async pluginFile(request) {
    return this.fixture.pluginFile(request)
  }
  async connect() {
    const fixture = this.fixture || (await startFixture({ pauseDownload: () => app.downloadGate }))
    app.testDrop = () => this.emit('offline')
    this.fixture = fixture
    return { origin: fixture.origin, headers: {}, version: '1.19.6' }
  }
  async disconnect() {
    this.fixture?.close()
    this.fixture = null
  }
}
const file = require.resolve('../desktop/ssh.cjs')
require.cache[file] = { id: file, filename: file, loaded: true, exports: { SshConnection } }
require('../desktop/main.cjs')
