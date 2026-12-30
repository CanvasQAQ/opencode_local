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
const { ConnectionError, healthTimeout } = require('../desktop/ssh.cjs')
const { inspectionFailure } = require('../desktop/serve-process.cjs')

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
  async diagnose(connection, trace) {
    app.lastDiagnostic = connection
    const port = connection.port || 4096
    // Keep progress updates observable across IPC, including the direct probe.
    const add = (stage, data) =>
      trace(stage, async (row) => {
        await new Promise((resolve) => setTimeout(resolve, (data.health?.durationMs || 0) + 12))
        Object.assign(row, data)
      })
    await add('config', { port: connection.sshPort || 22, proxy: false, userMatches: true })
    if (connection.user)
      await add('compare', {
        sameUser: false,
        sameHost: true,
        samePort: true,
        sameIdentity: true,
        sameProxy: true,
        port: connection.sshPort || 22,
      })
    await trace('login', async (row) => {
      if (app.holdDiagnostic) await new Promise((resolve) => (this.finishTest = resolve))
      else await new Promise((resolve) => setTimeout(resolve, 24))
      Object.assign(row, {
        userMatches: true,
        python: true,
        opencode: true,
        auth: false,
        usernameSet: false,
      })
    })
    await add('discovery', { port, source: connection.autoPort ? 'saved' : 'manual' })
    await add('tunnel', { port, localPort: 51921 })
    await add('health', {
      port,
      attempt: 1,
      state: 'error',
      status: 401,
      scheme: 'Basic',
      reason: 'HEALTH_AUTH',
    })
    await trace('events', null)
    await add('inspect', {
      state: 'warning',
      partial: false,
      health: { port, status: 401, scheme: 'Basic', durationMs: 21 },
      services: [
        {
          pid: 1438,
          port,
          owner: 'current',
          runtime: 'native',
          mode: 'serve',
          loopback: true,
          auth: true,
        },
        {
          pid: 1828,
          port: 51532,
          owner: 'current',
          runtime: 'native',
          mode: 'serve',
          loopback: true,
          auth: false,
        },
      ],
    })
    await add('cleanup', {})
  }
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
      child.once('close', async (code) => {
        signal.removeEventListener('abort', stop)
        app.removeListener('will-quit', stop)
        if (!inspect && app.agentFinishGate) await app.agentFinishGate
        resolve(code)
      })
    })
  }
  async stopService(connection, restart) {
    app.stopCalls ??= []
    app.stopCalls.push({ ...connection, restart })
    if (app.stopGate) await app.stopGate
    await new Promise((resolve) => setTimeout(resolve, 80))
    if (app.stopError) {
      const issue = inspectionFailure('stop', 11, app.stopError, connection.port)
      throw Object.assign(new ConnectionError(issue.reason, issue.message, 'stop', 11), issue)
    }
    app.stopped = true
    app.testSkill = 'after-start'
  }
  async pluginFile(request) {
    return this.fixture.pluginFile(request)
  }
  async hostRequest(request, signal) {
    return app.testHostRequest(this.host, request, signal)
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
    if (app.healthTimeout) throw Object.assign(healthTimeout(30000, false), { durationMs: 30000 })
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
    this.finishTest?.()
    // Keep the fixture's remote session history across a service restart.
    // The desktop gateway still closes its streams and revokes the route.
    if (this.fixture && app.stopped) return
    this.fixture?.close()
    this.fixture = null
  }
}
const file = require.resolve('../desktop/ssh.cjs')
require.cache[file].exports = { SshConnection, ConnectionError }
// Only the preinstall check should see the builder's selected plugins.
if (process.env.CHAMBER_TEST_SCOPE !== 'bundled-plugins') {
  const bundle = require.resolve('../build/bundled-plugins.json')
  const packages = []
  if (process.env.CHAMBER_TEST_SCOPE === 'plugin-host') {
    const { archive, readWorker } = require('../plugin-sdk/pack.cjs')
    const sample = readWorker(path.join(__dirname, '../plugin-sdk/examples/host-status'))
    packages.push(archive(sample).toString())
  }
  require.cache[bundle] = { id: bundle, filename: bundle, loaded: true, exports: packages }
}
// Match packaged worker resolution while keeping the SSH fixture outside ASAR.
if (process.env.CHAMBER_TEST_ASAR) {
  const source = require.resolve('../desktop/local-cache.cjs')
  const entry = require('node:path').join(process.env.CHAMBER_TEST_ASAR, 'local-cache.cjs')
  require.cache[source] = { id: entry, filename: entry, loaded: true, exports: require(entry) }
}
require('../desktop/main.cjs')
