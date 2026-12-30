'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const vm = require('node:vm')
const { readWorker, archive, write } = require('../plugin-sdk/pack.cjs')
const { verifyPackage } = require('../desktop/plugins.cjs')
const { bundledPlugins } = require('../scripts/build-plugin.cjs')

const sdk = path.join(__dirname, '../plugin-sdk')
const example = path.join(sdk, 'examples/session-summary')
const template = path.join(sdk, 'template')
function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-pack-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('standalone packer needs no host or dependencies and includes only plugin inputs', (t) => {
  const cwd = scratch(t)
  fs.copyFileSync(path.join(sdk, 'pack.cjs'), path.join(cwd, 'pack.cjs'))
  fs.cpSync(example, path.join(cwd, 'sample'), { recursive: true })
  fs.writeFileSync(path.join(cwd, 'sample', '.env'), 'SENTINEL')
  const output = execFileSync(process.execPath, ['pack.cjs', 'sample'], { cwd, encoding: 'utf8' })
  const file = path.join('dist', 'session-summary-1.0.0.chamber-plugin')
  assert.equal(output.trim(), '已打包 ' + file)
  const bytes = fs.readFileSync(path.join(cwd, file))
  assert.ok(!bytes.includes('SENTINEL'))
  assert.deepEqual(Object.keys(JSON.parse(bytes)), ['payload'])
  const pkg = verifyPackage(bytes)
  assert.equal(pkg.info.id, 'session-summary')
  assert.equal(pkg.script, fs.readFileSync(path.join(example, 'index.js'), 'utf8'))
})

test('project CLI builds approval by default and rejects unsupported options', (t) => {
  const cwd = scratch(t)
  const cli = path.join(__dirname, '../scripts/build-plugin.cjs')
  const { version } = require('../modules/auto-approval/manifest.json')
  const build = (...args) =>
    execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', stdio: 'pipe' })
  const file = path.join('dist', 'plugins', 'quick-approval-' + version + '.chamber-plugin')
  assert.equal(build().trim(), '已打包 ' + file)
  const bytes = fs.readFileSync(path.join(cwd, file))
  assert.deepEqual(Object.keys(JSON.parse(bytes)), ['payload'])
  const { info, script, css } = verifyPackage(bytes)
  assert.equal(info.id, 'permission-review')
  assert.equal(info.runtime, 'native')
  assert.match(script, /export default/)
  assert.ok(css.length > 0)
  assert.throws(() => build('--unknown'), /用法 npm run plugin:build/)
  assert.deepEqual(fs.readFileSync(path.join(cwd, file)), bytes)
})

test('project CLI and SDK produce identical packages for examples and external directories', (t) => {
  const cwd = scratch(t)
  const cli = path.join(__dirname, '../scripts/build-plugin.cjs')
  const external = path.join(cwd, 'another developer')
  fs.cpSync(template, external, { recursive: true })
  for (const [target, folder] of [
    ['session-summary', example],
    ['status-demo', path.join(sdk, 'examples/status-demo')],
    ['host-status', path.join(sdk, 'examples/host-status')],
    [external, external],
  ]) {
    execFileSync(process.execPath, [cli, target], { cwd })
    const plugin = readWorker(folder)
    const file = plugin.id + '-' + plugin.version + '.chamber-plugin'
    const bytes = fs.readFileSync(path.join(cwd, 'dist', 'plugins', file))
    assert.deepEqual(bytes, archive(plugin))
    const { info } = verifyPackage(bytes)
    assert.equal(info.id, plugin.id)
    assert.equal(info.runtime, 'worker')
    assert.deepEqual(info.permissions, plugin.permissions)
    if (target === 'host-status') assert.deepEqual(info.host.files, ['/proc/meminfo'])
  }
})

test('bundled plugins contain only the requested archives, in order, without local paths', (t) => {
  const external = path.join(scratch(t), 'another developer')
  fs.cpSync(template, external, { recursive: true })
  fs.writeFileSync(path.join(external, '.env'), 'SENTINEL')
  const packages = bundledPlugins(['auto-approval', 'context-images', 'session-summary', external])
  const plugins = packages.map((source) => verifyPackage(Buffer.from(source)))
  assert.deepEqual(
    plugins.map(({ info }) => info.id),
    ['permission-review', 'context-images', 'session-summary', readWorker(external).id],
  )
  assert.equal(plugins[0].info.runtime, 'native')
  assert.ok(plugins[1].serverScript)
  assert.equal(packages[2], archive(readWorker(example)).toString())
  assert.equal(packages[3], archive(readWorker(external)).toString())
  assert.ok(!packages[3].includes(external) && !packages[3].includes('SENTINEL'))
  assert.deepEqual(bundledPlugins([]), [])
})

test('bundling rejects unknown targets and conflicting plugin IDs even for distinct variants', () => {
  assert.throws(() => bundledPlugins(['missing-plugin']), /找不到插件清单 missing-plugin/)
  assert.throws(
    () => bundledPlugins(['auto-approval', 'personal-approval']),
    /插件标识重复 permission-review/,
  )
  assert.throws(() => bundledPlugins(['session-summary', example]), /插件标识重复 session-summary/)
})

test('packing detects syntax errors, never runs source, blocks native slots and unsafe output names', (t) => {
  const folder = scratch(t)
  const manifest = path.join(folder, 'manifest.json')
  const source = path.join(folder, 'index.js')
  const base = JSON.parse(fs.readFileSync(path.join(template, 'manifest.json')))
  fs.writeFileSync(manifest, JSON.stringify(base))
  fs.writeFileSync(source, 'throw Error("do not run while packing")')
  assert.ok(readWorker(folder).script)
  fs.writeFileSync(source, 'function activate({')
  assert.throws(() => readWorker(folder), SyntaxError)
  for (const patch of [
    { api: 1 },
    { runtime: 'native' },
    { id: 'permission-review' },
    { script: 'unexpected' },
  ]) {
    fs.writeFileSync(manifest, JSON.stringify({ ...base, ...patch }))
    assert.throws(() => readWorker(folder), /Worker/)
  }
  assert.throws(() => write(Buffer.alloc(0), '../outside', '1.0.0', folder), /version/)
})

// Exercise the trusted samples with mock callbacks. The packer never executes user code.
test('host status waits for consent, skips overlapping polls and recovers after a failed read', async () => {
  const plugin = readWorker(path.join(sdk, 'examples/host-status'))
  let poll, change, item, result
  let reads = 0
  const commands = new Map()
  const host = { authorized: false }
  const activate = vm.runInNewContext(plugin.script + '\nactivate', {
    setInterval(callback, ms) {
      assert.equal(ms, 60000)
      poll = callback
    },
  })
  await activate({
    commands: { register: (id, command) => commands.set(id, command) },
    status: {
      create: () => ({
        ready: Promise.resolve(),
        update: (patch) => {
          item = patch
        },
      }),
    },
    host: {
      onChange: (fn) => {
        change = fn
      },
      current: async () => host,
      readText: async (file) => {
        assert.equal(file, '/proc/meminfo')
        reads++
        return result
      },
    },
  })
  await change(host)
  await poll()
  assert.equal(reads, 0)
  assert.equal(item.onClick.content.at(-1).command, 'authorize')
  let finish
  result = new Promise((resolve) => (finish = resolve))
  host.authorized = true
  const pending = change(host)
  await poll()
  await commands.get('refresh')()
  assert.equal(reads, 1)
  finish('MemTotal: 1024 kB\n')
  await pending
  assert.equal(item.icon.type, 'text')
  result = 'MemTotal: 1024 kB\nMemAvailable: 512 kB\n'
  await poll()
  assert.equal(reads, 2)
  assert.equal(item.icon.value, 50)
  assert.equal(item.onClick.content.at(-1).command, 'refresh')
  for (const failed of [false, true]) {
    const late = Promise.withResolvers()
    result = late.promise
    const inFlight = change({ authorized: true })
    await change({ authorized: false })
    if (failed) late.reject(Error('revoked'))
    else late.resolve('MemTotal: 1024 kB\nMemAvailable: 0 kB\n')
    await inFlight
    assert.equal(item.onClick.content.at(-1).command, 'authorize')
  }
})

function sample(folder, methods) {
  const plugin = readWorker(folder)
  const commands = new Map()
  const events = new Map()
  const activate = vm.runInNewContext(plugin.script + '\nactivate', {})
  activate({
    commands: { register: (name, fn) => commands.set(name, fn) },
    events: { on: (name, fn) => events.set(name, fn) },
    ...methods,
  })
  assert.deepEqual(
    [...commands.keys()],
    plugin.commands.map((c) => c.id),
  )
  return { commands, events }
}
test('sample reads only the requested session and respects its live setting', async () => {
  let includeAssistant = true
  let page
  const { commands, events } = sample(example, {
    settings: { get: async () => includeAssistant },
    messages: {
      list: async (id) => {
        assert.equal(id, 'target')
        return [
          { role: 'user', text: '问' },
          { role: 'assistant', text: '回答' },
        ]
      },
    },
    ui: {
      show: async (content) => {
        page = content
      },
    },
  })
  const session = { id: 'target', title: '示例' }
  events.get('session.idle')(session)
  await commands.get('show')({ session })
  assert.equal(page.view, 'panel')
  assert.match(page.text, /助手 · 1 条消息，2 个字符/)
  assert.match(page.text, /最近完成/)
  includeAssistant = false
  await commands.get('show')({ session })
  assert.doesNotMatch(page.text, /助手/)
  await commands.get('count-message')({ message: { text: '好👋🏾' } })
  assert.equal(page.view, 'dialog')
  assert.match(page.text, /^2 个字符/)
})
test('template inserts configured text into a draft', async () => {
  let draft = '原文'
  const { commands } = sample(template, {
    settings: { get: async () => '提示词' },
    composer: {
      insert: async (text) => {
        draft += text
      },
    },
  })
  await commands.get('insert')()
  assert.equal(draft, '原文提示词')
})
