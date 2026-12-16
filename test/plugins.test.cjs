const { test } = require('node:test')
const assert = require('node:assert/strict')
const { generateKeyPairSync, sign } = require('node:crypto')
const { verifyPackage, createPlugins } = require('../desktop/plugins.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const accept = { showMessageBox: async () => ({ response: 1 }) }
const worker = {
  id: 'test-plugin',
  api: 2,
  name: '扩展',
  version: '1.0.0',
  permissions: ['storage'],
  commands: [{ id: 'report', title: '报告', menu: ['composer.toolbar'] }],
}
const native = {
  id: 'permission-review',
  runtime: 'native',
  permissions: ['permission.read', 'permission.reply', 'storage'],
  commands: [],
}
function pack(overrides = {}, signed = false) {
  const payload = JSON.stringify({
    ...worker,
    script: 'function activate(api) {}',
    css: '',
    ...overrides,
  })
  const signature = signed
    ? sign(null, Buffer.from(payload), privateKey).toString('base64')
    : undefined
  return Buffer.from(JSON.stringify({ payload, signature }))
}
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const install = (bytes) => ({ action: 'install', bytes })

test('only approval packages can be native and signatures are always checked when present', () => {
  const original = pack({ ...native, api: 1 }, true)
  assert.equal(verifyPackage(original, publicKey).info.runtime, 'native')
  assert.throws(() => verifyPackage(original), /签名/)
  assert.throws(
    () => verifyPackage(Buffer.from(original.toString().replace('activate', 'edited')), publicKey),
    /签名/,
  )
  assert.throws(() => verifyPackage(pack({ runtime: 'native' })), /不兼容/)
  assert.throws(() => verifyPackage(pack({ runtime: 'native' }, true), publicKey), /不兼容/)
  assert.throws(() => verifyPackage(pack({ id: 'permission-review' })), /不兼容/)
  assert.throws(() => verifyPackage(pack({ api: 1 }, true), publicKey), /不兼容/)
  assert.throws(() => verifyPackage(pack({ api: 3 })), /不兼容/)
  assert.throws(() => verifyPackage(Buffer.alloc(2 * 1024 * 1024 + 1)), /过大/)
  for (const bytes of [pack(), pack(native)]) {
    const { payload } = JSON.parse(bytes)
    for (const signature of ['', null, 'bad', false])
      assert.throws(
        () => verifyPackage(Buffer.from(JSON.stringify({ payload, signature }))),
        /签名/,
      )
  }
})

test('manual unsigned approval installs require confirmation and expose only native assets', async (t) => {
  for (const api of [1, 2]) {
    const dir = temp(t)
    const registry = createPlugins(dir)
    const bytes = pack({ ...native, api, css: '.approval{}' })
    const dialog = {
      showMessageBox: t.mock.fn(async (_win, options) => {
        assert.equal(options.type, 'warning')
        assert.equal(options.defaultId, 0)
        assert.equal(options.cancelId, 0)
        assert.match(options.detail, /未验证|未签名/)
        assert.match(options.detail, /原生|客户端界面/)
        assert.match(options.detail, /批准|审批/)
        return { response: 1 }
      }),
    }
    const [installed] = await registry.manage(install(bytes), dialog)
    assert.equal(dialog.showMessageBox.mock.callCount(), 1)
    assert.equal(installed.runtime, 'native')
    assert.equal(installed.signed, false)
    const restored = createPlugins(dir)
    assert.deepEqual(restored.status(), [installed])
    const base = '/plugin/' + installed.digest
    assert.match(restored.asset(base + '.js'), /activate/)
    assert.equal(restored.asset(base + '.css'), '.approval{}')
    assert.equal(restored.worker(installed.digest), undefined)
    await restored.manage({ action: 'enable', id: native.id, enabled: false })
    assert.equal(restored.asset(base + '.js'), undefined)
    assert.equal(restored.asset(base + '.css'), undefined)
  }
})

test('unsigned approval updates require consent to replace signed code and stay hash-bound', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir, publicKey)
  const [original] = await registry.manage(install(pack(native, true)), accept)
  const update = { ...install(pack({ ...native, version: '2.0.0' })), id: native.id }
  const decline = t.mock.fn(async () => ({ response: 0 }))
  await registry.manage(update, { showMessageBox: decline })
  assert.equal(decline.mock.callCount(), 1)
  const [, prompt] = decline.mock.calls[0].arguments
  assert.equal(prompt.type, 'warning')
  assert.equal(prompt.defaultId, 0)
  assert.match(prompt.detail, /已签名|签名已验证/)
  assert.match(prompt.detail, /未签名|未验证/)
  assert.deepEqual(createPlugins(dir, publicKey).status(), [original])
  const [updated] = await registry.manage(update, accept)
  assert.equal(updated.signed, false)
  assert.equal(updated.version, '2.0.0')
  assert.deepEqual(updated.pins, original.pins)
  const restored = createPlugins(dir, publicKey)
  assert.deepEqual(restored.status(), [updated])
  const route = '/plugin/' + updated.digest + '.js'
  assert.ok(restored.asset(route))
  assert.equal(restored.asset('/plugin/' + original.digest + '.js'), undefined)
  const [{ file }] = JSON.parse(fs.readFileSync(path.join(dir, 'plugins', 'index.json')))
  fs.writeFileSync(path.join(dir, 'plugins', file), pack({ ...native, script: 'edited()' }))
  const damaged = createPlugins(dir, publicKey)
  assert.ok(damaged.status()[0].problem)
  assert.equal(damaged.asset(route), undefined)
})

test('unsigned native files cannot silently migrate or load as development directories', async (t) => {
  const dir = temp(t)
  const bytes = pack({ ...native, api: 1 })
  fs.writeFileSync(path.join(dir, 'permission.chamber-plugin'), bytes)
  const registry = createPlugins(dir)
  assert.equal(
    registry.status().some((p) => p.enabled),
    false,
  )
  const url = '/plugin/' + verifyPackage(bytes).info.digest + '.js'
  assert.equal(registry.asset(url), undefined)
  await registry.manage(install(bytes), accept)
  assert.ok(registry.asset(url))
  const folder = temp(t)
  fs.writeFileSync(path.join(folder, 'index.js'), 'function activate() {}')
  const dialog = { ...accept, showOpenDialog: async () => ({ filePaths: [folder] }) }
  for (const api of [1, 2]) {
    fs.writeFileSync(
      path.join(folder, 'manifest.json'),
      JSON.stringify({ ...worker, ...native, api }),
    )
    await assert.rejects(registry.manage({ action: 'developer' }, dialog), /原生插件/)
  }
})

test('worker manifests validate commands, settings and capabilities without running code', () => {
  const good = verifyPackage(
    pack({
      script: 'throw Error("not evaluated")',
      settings: [{ key: 'names', title: '标记', type: 'boolean' }],
    }),
  )
  assert.equal(good.info.runtime, 'worker')
  assert.equal(good.info.signed, false)
  assert.equal(good.info.settings[0].default, false)
  for (const invalid of [
    { id: '../plugins' },
    { id: 'constructor' },
    { name: '换\n行' },
    { css: '*{}' },
    { script: '(' },
    { permissions: ['outbound'] },
    { permissions: ['permission.reply'] },
    { permissions: ['events', 'events'] },
    { commands: [{ id: 'report', title: '报告', menu: ['dom'] }] },
    { commands: worker.commands.concat(worker.commands) },
    { commands: [{ id: 'report', title: '报告', when: 'malformed' }] },
    { settings: [{ key: 'names', title: '标记', type: 'boolean', default: 'true' }] },
  ])
    assert.throws(() => verifyPackage(pack(invalid)))
})

test('legacy package migrates alongside new plugins and keeps toolbar and enable choices through updates', async (t) => {
  const dir = temp(t)
  const legacy = path.join(dir, 'permission.chamber-plugin')
  fs.writeFileSync(legacy, pack({ ...native, api: 1 }, true))
  const registry = createPlugins(dir, publicKey)
  const [old] = registry.status()
  assert.deepEqual(old.pins, ['controls'])
  assert.ok(registry.asset('/plugin/' + old.digest + '.js'))
  assert.equal(registry.worker(old.digest), undefined)
  const msg = []
  const dialog = {
    showMessageBox: async (w, options) => {
      msg.push(options)
      return { response: 1 }
    },
  }
  const [, item] = await registry.manage(install(new Uint8Array(pack())), dialog)
  assert.equal(msg[0].defaultId, 0)
  assert.match(msg[0].detail, /来源未验证/)
  assert.match(msg[0].detail, /保存插件数据/)
  assert.equal(item.script, undefined)
  assert.match(registry.worker(item.digest), /activate/)
  assert.equal(registry.asset('/plugin/' + item.digest + '.js'), undefined)
  await registry.manage({ id: item.id, action: 'pin', command: 'report', pinned: true })
  await registry.manage({ id: old.id, action: 'pin', command: 'controls', pinned: false })
  await registry.manage({ id: old.id, action: 'enable', enabled: false })
  assert.equal(registry.asset('/plugin/' + old.digest + '.js'), undefined)
  await registry.manage(install(pack({ ...native, version: '1.1.0' }, true)), dialog)
  assert.match(msg[1].detail, /发布者签名已验证/)
  const restored = createPlugins(dir, publicKey)
  const [fresh, extra] = restored.status()
  assert.equal(fresh.version, '1.1.0')
  assert.deepEqual(fresh.pins, [])
  assert.deepEqual(extra.pins, ['report'])
  assert.equal(fresh.enabled, false)
  await restored.manage({ id: fresh.id, action: 'enable', enabled: true })
  assert.ok(restored.asset('/plugin/' + fresh.digest + '.js'))
  assert.equal(restored.asset('/plugin/' + old.digest + '.js'), undefined)
  await restored.manage({ action: 'remove', id: fresh.id })
  assert.deepEqual(createPlugins(dir, publicKey).status(), [extra])
})

test('updates are identity-bound and unsigned code cannot replace a signed worker', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir, publicKey)
  const [original] = await registry.manage(install(pack({}, true)), accept)
  await assert.rejects(registry.manage(install(pack()), accept), /未签名/)
  await assert.rejects(
    registry.manage({ ...install(pack({ id: 'another' })), id: worker.id }, accept),
    /不一致/,
  )
  await registry.manage(install(pack({ version: '2.0.0' }, true)), {
    showMessageBox: async () => ({ response: 0 }),
  })
  await registry.manage({ action: 'install' }, { showOpenDialog: async () => ({ canceled: true }) })
  assert.deepEqual(createPlugins(dir, publicKey).status(), [original])
})

test('corrupt signed or unsigned packages never leak code, damage stays isolated, original bytes remain recoverable', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir, publicKey)
  const [first] = await registry.manage(install(pack()), accept)
  const both = await registry.manage(install(pack(native, true)), accept)
  const index = path.join(dir, 'plugins', 'index.json')
  const [{ file }] = JSON.parse(fs.readFileSync(index))
  const copy = path.join(dir, 'plugins', file)
  fs.writeFileSync(copy, pack({ script: 'function activate() { throw Error("edited") }' }))
  const damaged = createPlugins(dir, publicKey)
  assert.ok(damaged.status()[0].problem)
  assert.equal(damaged.worker(first.digest), undefined)
  assert.ok(damaged.asset('/plugin/' + both[1].digest + '.js'))
  fs.writeFileSync(copy, pack())
  assert.deepEqual(createPlugins(dir, publicKey).status(), both)
  fs.writeFileSync(index, 'corrupt')
  const corrupt = createPlugins(dir, publicKey)
  assert.equal(corrupt.status()[0].enabled, false)
  assert.equal(corrupt.worker(first.digest), undefined)
})

test('developer loads a snapshot; reload rejects broken code, different ids and unconfirmed capability changes', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir)
  const folder = temp(t)
  const manifest = path.join(folder, 'manifest.json')
  const main = path.join(folder, 'index.js')
  fs.writeFileSync(manifest, JSON.stringify(worker))
  fs.writeFileSync(main, 'function activate() {}')
  const dialog = { ...accept, showOpenDialog: async () => ({ filePaths: [folder] }) }
  const [old] = await registry.manage({ action: 'developer' }, dialog)
  assert.ok(old.developer)
  const reload = { action: 'reload', id: worker.id }
  fs.writeFileSync(main, 'function activate() {')
  await assert.rejects(registry.manage(reload, dialog), /语法/)
  assert.deepEqual(createPlugins(dir).status(), [old])
  fs.writeFileSync(main, 'function activate() { return 1 }')
  const [updated] = await registry.manage(reload)
  assert.notEqual(updated.digest, old.digest)
  fs.writeFileSync(manifest, JSON.stringify({ ...worker, id: 'another' }))
  await assert.rejects(registry.manage(reload, dialog), /不一致/)
  fs.writeFileSync(manifest, JSON.stringify({ ...worker, permissions: ['message.read'] }))
  const result = await registry.manage(reload, { showMessageBox: async () => ({ response: 0 }) })
  assert.deepEqual(result, [updated])
  await registry.manage({ action: 'remove', id: worker.id })
  assert.deepEqual(createPlugins(dir).status(), [])
  assert.ok(fs.existsSync(main))
})

test('pins are capped across plugins; suspended workers are inaccessible; in-flight installs cannot race', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir)
  const gate = Promise.withResolvers()
  const installing = registry.manage(install(pack()), { showMessageBox: () => gate.promise })
  await assert.rejects(registry.manage(install(pack()), accept), /正在处理/)
  gate.resolve({ response: 1 })
  await installing
  const pin = (id) => registry.manage({ id, action: 'pin', command: 'report', pinned: true })
  for (const id of ['one', 'two', 'three']) {
    await registry.manage(install(pack({ id })), accept)
    await pin(id)
  }
  await assert.rejects(pin(worker.id), /最多固定/)
  await assert.rejects(
    registry.manage({ id: worker.id, action: 'pin', command: 'missing', pinned: true }),
    /不能固定/,
  )
  const [item] = await registry.manage({ action: 'enable', id: worker.id, enabled: false })
  assert.equal(registry.worker(item.digest), undefined)
  assert.deepEqual(createPlugins(dir).status(), registry.status())
})
