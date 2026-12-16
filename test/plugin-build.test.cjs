'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { generateKeyPairSync } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const vm = require('node:vm')
const { readWorker, archive, write } = require('../plugin-sdk/pack.cjs')
const { verifyPackage } = require('../desktop/plugins.cjs')

const sdk = path.join(__dirname, '../plugin-sdk')
const example = path.join(sdk, 'examples/session-summary')
const template = path.join(sdk, 'template')
function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-pack-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('standalone packer needs no host, key or dependencies and includes only plugin inputs', (t) => {
  const cwd = scratch(t)
  fs.copyFileSync(path.join(sdk, 'pack.cjs'), path.join(cwd, 'pack.cjs'))
  fs.cpSync(example, path.join(cwd, 'sample'), { recursive: true })
  fs.writeFileSync(path.join(cwd, 'sample', '.env'), 'SENTINEL')
  execFileSync(process.execPath, ['pack.cjs', 'sample'], { cwd })
  const bytes = fs.readFileSync(path.join(cwd, 'dist', 'session-summary-1.0.0.chamber-plugin'))
  assert.ok(!bytes.includes('SENTINEL'))
  assert.equal(JSON.parse(bytes).signature, undefined)
  const pkg = verifyPackage(bytes)
  assert.equal(pkg.info.id, 'session-summary')
  assert.equal(pkg.info.signed, false)
  assert.equal(pkg.script, fs.readFileSync(path.join(example, 'index.js'), 'utf8'))
})

test('default approval build needs no signing key, while --sign still requires one', (t) => {
  const cwd = scratch(t)
  const cli = path.join(__dirname, '../scripts/build-plugin.cjs')
  const { version } = require('../modules/auto-approval/manifest.json')
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd }
  const build = (...args) =>
    execFileSync(process.execPath, [cli, ...args], { cwd, env, stdio: 'pipe' })
  build()
  const file = path.join(cwd, 'dist', 'plugins', 'quick-approval-' + version + '.chamber-plugin')
  const bytes = fs.readFileSync(file)
  assert.equal(Object.hasOwn(JSON.parse(bytes), 'signature'), false)
  const { info, script, css } = verifyPackage(bytes)
  assert.equal(info.id, 'permission-review')
  assert.equal(info.runtime, 'native')
  assert.equal(info.signed, false)
  assert.match(script, /export default/)
  assert.ok(css.length > 0)
  assert.throws(() => build('--sign'), /publisher\.pem|私钥/)
  assert.deepEqual(fs.readFileSync(file), bytes)
  assert.equal(
    fs.existsSync(path.join(cwd, '.config', 'chamber-local-signing', 'publisher.pem')),
    false,
  )
})

test('project CLI accepts an example name or an external directory, defaulting to unsigned', (t) => {
  const cwd = scratch(t)
  const cli = path.join(__dirname, '../scripts/build-plugin.cjs')
  const external = path.join(cwd, 'another developer')
  fs.cpSync(template, external, { recursive: true })
  for (const [target, name] of [
    ['session-summary', 'session-summary'],
    [external, 'draft-template'],
  ]) {
    execFileSync(process.execPath, [cli, target], { cwd })
    const bytes = fs.readFileSync(path.join(cwd, 'dist', 'plugins', name + '-1.0.0.chamber-plugin'))
    const { info } = verifyPackage(bytes)
    assert.equal(info.id, name)
    assert.equal(info.signed, false)
  }
})

test('worker package can optionally be signed without changing activation or privilege', () => {
  const plugin = readWorker(template)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const plain = verifyPackage(archive(plugin))
  const signed = verifyPackage(archive(plugin, privateKey), publicKey)
  assert.equal(signed.info.runtime, 'worker')
  assert.equal(signed.info.signed, true)
  assert.equal(plain.script, signed.script)
  assert.deepEqual(plain.info.permissions, signed.info.permissions)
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

// Exercise the two trusted samples with mock callbacks. The packer never executes user code.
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
