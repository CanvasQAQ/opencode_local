const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPlugins } = require('../desktop/plugins.cjs')

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundled-plugins-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const worker = {
  api: 2,
  id: 'report',
  name: '报告',
  version: '1.0.0',
  permissions: [],
  commands: [{ id: 'show', title: '查看', menu: ['composer.toolbar'] }],
}
const script = 'function activate() {}'
const pack = (fields = {}) =>
  JSON.stringify({ payload: JSON.stringify({ ...worker, script, ...fields }) })
const accept = { showMessageBox: async () => ({ response: 1 }) }
const enable = (id, enabled = true) => ({ action: 'enable', id, enabled })

test('empty builds leave fresh profiles untouched and ignore unregistered files', (t) => {
  const dir = temp(t)
  assert.deepEqual(createPlugins(dir, []).status(), [])
  assert.deepEqual(fs.readdirSync(dir), [])
  const home = path.join(dir, 'plugins')
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(home, 'dropped.chamber-plugin'), pack())
  assert.deepEqual(createPlugins(dir, []).status(), [])
  assert.equal(fs.existsSync(path.join(home, 'index.json')), false)
})

test('bundled workers keep user choices through upgrades, rollbacks and builds without plugins', async (t) => {
  const dir = temp(t)
  const first = createPlugins(dir, [pack({ version: '1.9.0' })])
  const [plugin] = first.status()
  assert.equal(plugin.bundled, true)
  assert.equal(first.worker(plugin.digest), script)
  await first.manage({ action: 'pin', id: plugin.id, command: 'show', pinned: true })
  await first.manage(enable(plugin.id, false))
  const updated = createPlugins(dir, [pack({ version: '1.10.0' })])
  const [next] = updated.status()
  assert.equal(next.version, '1.10.0')
  assert.equal(next.enabled, false)
  assert.deepEqual(next.pins, ['show'])
  assert.deepEqual(createPlugins(dir, [pack()]).status(), [next])
  assert.deepEqual(createPlugins(dir).status(), [next])
})

test('bundled workers require consent before accessing messages and again for new permissions', async (t) => {
  const dir = temp(t)
  const permissions = ['message.read']
  const initial = pack({ permissions })
  const first = createPlugins(dir, [initial])
  const [plugin] = first.status()
  assert.equal(plugin.enabled, false)
  assert.equal(first.worker(plugin.digest), undefined)
  const decline = t.mock.fn(async () => ({ response: 0 }))
  const action = enable(plugin.id)
  assert.deepEqual(await first.manage(action, { showMessageBox: decline }), [plugin])
  assert.match(decline.mock.calls[0].arguments[1].detail, /读取消息/)
  const restored = createPlugins(dir, [initial])
  assert.deepEqual(restored.status(), [plugin])
  const confirm = t.mock.fn(accept.showMessageBox)
  await restored.manage(action, { showMessageBox: confirm })
  assert.equal(confirm.mock.callCount(), 1)
  const upgraded = createPlugins(dir, [pack({ permissions, version: '1.1.0' })])
  const [approved] = upgraded.status()
  assert.equal(approved.version, '1.1.0')
  assert.equal(upgraded.worker(approved.digest), script)
  const expanded = pack({ permissions: [...permissions, 'file.read'], version: '2.0.0' })
  const paused = createPlugins(dir, [expanded])
  const [pending] = paused.status()
  assert.equal(pending.version, '2.0.0')
  assert.equal(pending.enabled, false)
  assert.equal(paused.worker(pending.digest), undefined)
  await paused.manage(action, { showMessageBox: decline })
  assert.match(decline.mock.calls[1].arguments[1].detail, /读取项目文件/)
  assert.equal(paused.worker(pending.digest), undefined)
})

test('native approval requires a warning and never silently switches to another variant', async (t) => {
  const dir = temp(t)
  const native = { id: 'permission-review', runtime: 'native', name: '快速批准' }
  const registry = createPlugins(dir, [pack(native)])
  const [plugin] = registry.status()
  const url = '/plugin/' + plugin.digest + '.js'
  assert.equal(registry.asset(url), undefined)
  const confirm = t.mock.fn(accept.showMessageBox)
  const approved = await registry.manage(enable(plugin.id), { showMessageBox: confirm })
  const [, prompt] = confirm.mock.calls[0].arguments
  assert.equal(prompt.type, 'warning')
  assert.equal(prompt.defaultId, 0)
  assert.equal(registry.asset(url), script)
  const other = pack({ ...native, name: '直接批准（自用）', version: '2.0.0' })
  assert.deepEqual(createPlugins(dir, [other]).status(), approved)
  const update = createPlugins(dir, [pack({ ...native, version: '1.1.0' })])
  const [pending] = update.status()
  assert.equal(pending.version, '1.1.0')
  assert.equal(pending.enabled, false)
  assert.equal(update.asset('/plugin/' + pending.digest + '.js'), undefined)
  await update.manage(enable(plugin.id), { showMessageBox: confirm })
  assert.equal(confirm.mock.callCount(), 2)
})

test('removing a bundled plugin persists even when a newer package ships', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir, [pack()])
  await registry.manage({ action: 'remove', id: worker.id })
  assert.deepEqual(createPlugins(dir, [pack()]).status(), [])
  const updated = createPlugins(dir, [pack({ version: '2.0.0' }), pack({ id: 'other' })])
  assert.deepEqual(
    updated.status().map((p) => p.id),
    ['other'],
  )
  assert.deepEqual(createPlugins(dir, [pack()]).status(), updated.status())
  const manual = await updated.manage({ action: 'install', bytes: Buffer.from(pack()) }, accept)
  assert.equal(manual.find((p) => p.id === worker.id).bundled, false)
  assert.deepEqual(createPlugins(dir, [pack({ version: '3.0.0' })]).status(), manual)
})

test('manual installs, file updates and development snapshots take precedence over bundled updates', async (t) => {
  const manual = { action: 'install', bytes: Buffer.from(pack({ version: '1.1.0' })) }
  const newer = pack({ version: '2.0.0' })
  for (const bundled of [[], [pack()], [manual.bytes.toString()]]) {
    const dir = temp(t)
    const installed = await createPlugins(dir, bundled).manage(manual, accept)
    assert.equal(installed[0].bundled, false)
    assert.deepEqual(createPlugins(dir, [newer]).status(), installed)
  }
  const dir = temp(t)
  const folder = temp(t)
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(worker))
  fs.writeFileSync(path.join(folder, 'index.js'), script)
  const dialog = { ...accept, showOpenDialog: async () => ({ filePaths: [folder] }) }
  const development = await createPlugins(dir).manage({ action: 'developer' }, dialog)
  assert.deepEqual(createPlugins(dir, [newer]).status(), development)
})

test('bundling does not overwrite damaged packages or an unreadable index', (t) => {
  const dir = temp(t)
  const home = path.join(dir, 'plugins')
  const index = path.join(home, 'index.json')
  createPlugins(dir, [pack()])
  const [{ file }] = JSON.parse(fs.readFileSync(index))
  const local = path.join(home, file)
  for (const target of [local, index]) {
    fs.writeFileSync(target, 'corrupt')
    const [broken] = createPlugins(dir, [pack({ version: '2.0.0' })]).status()
    assert.ok(broken.problem)
    assert.equal(broken.enabled, false)
    assert.equal(fs.readFileSync(target, 'utf8'), 'corrupt')
  }
})
