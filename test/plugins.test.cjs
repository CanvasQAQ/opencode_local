const { test } = require('node:test')
const assert = require('node:assert/strict')
const { verifyPackage, createPlugins } = require('../desktop/plugins.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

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
function pack(overrides = {}, metadata = {}) {
  const payload = JSON.stringify({
    ...worker,
    script: 'function activate(api) {}',
    css: '',
    ...overrides,
  })
  return Buffer.from(JSON.stringify({ payload, ...metadata }))
}
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugins-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const install = (bytes) => ({ action: 'install', bytes })
const hostPlugin = { permissions: ['host.read'], host: { files: ['/proc/meminfo'] } }
const login = { host: 'test.example', user: 'dev', sshPort: 2200 }

test('host grants survive restarts and toggle, stay scoped to SSH logins and can be revoked offline', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir)
  const [installed] = await registry.manage(install(pack(hostPlugin)), accept)
  const { id, digest } = installed
  assert.equal(installed.trustedHost, false)
  assert.deepEqual(installed.hostGrants, [])
  const grant = registry.grantHost(digest, {
    ...login,
    prefix: 'secret',
    port: 1234,
    workspace: { directory: '/a' },
  })
  assert.deepEqual(grant, { key: grant.key, ...login })
  assert.deepEqual(
    registry.grantHost(digest, { ...login, port: 5678, workspace: { directory: '/b' } }),
    grant,
  )
  const other = [
    registry.grantHost(digest, { ...login, user: 'other' }),
    registry.grantHost(digest, { ...login, host: 'other.example' }),
    registry.grantHost(digest, { ...login, sshPort: 22 }),
    registry.grantHost(digest, { host: login.host }),
  ]
  assert.equal(other.at(-1).sshPort, null)
  assert.equal(other.at(-1).user, '')
  assert.deepEqual(registry.status()[0].hostGrants, [grant, ...other])
  await registry.manage({ action: 'enable', enabled: false, id })
  assert.throws(() => registry.grantHost(digest, login))
  assert.ok(!fs.readFileSync(path.join(dir, 'plugins', 'index.json'), 'utf8').includes('secret'))
  const restored = createPlugins(dir)
  assert.deepEqual(restored.status()[0].hostGrants, [grant, ...other])
  await restored.manage({ action: 'enable', id, enabled: true })
  assert.deepEqual(restored.status()[0].hostGrants, [grant, ...other])
  const [repacked] = await restored.manage(install(pack(hostPlugin, { revision: 2 })), accept)
  assert.deepEqual(repacked.hostGrants, [grant, ...other])
  const revoke = { action: 'revoke-host', id, digest, key: grant.key }
  await assert.rejects(restored.manage({ ...revoke, digest: 'stale' }), /授权已变化/)
  const [revoked] = await restored.manage(revoke)
  assert.deepEqual(revoked.hostGrants, other)
  await assert.rejects(restored.manage(revoke), /授权已变化/)
  assert.deepEqual(createPlugins(dir).status(), [revoked])
})

test('restore deduplicates logins and never widens a project-only grant', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir)
  const [{ id, digest }] = await registry.manage(install(pack(hostPlugin)), accept)
  const accepted = registry.grantHost(digest, login)
  const scoped = registry.grantHost(digest, { ...login, host: 'scoped.example' })
  const duplicate = registry.grantHost(digest, { ...login, host: 'duplicate.example' })
  const index = path.join(dir, 'plugins', 'index.json')
  const rows = JSON.parse(fs.readFileSync(index))
  const { grants } = rows[0].hostAccess
  assert.deepEqual(grants, [accepted, scoped, duplicate])
  grants[0].directory = null
  grants[1].directory = '/project'
  grants[2].host = login.host
  fs.writeFileSync(index, JSON.stringify(rows))
  const restored = createPlugins(dir)
  assert.deepEqual(restored.status()[0].hostGrants, [accepted])
  await restored.manage({ action: 'enable', id, enabled: false })
  assert.deepEqual(JSON.parse(fs.readFileSync(index))[0].hostAccess.grants, [accepted])
})

test('host grants are bound to the installed payload and never survive removal', async (t) => {
  const dir = temp(t)
  const folder = temp(t)
  const registry = createPlugins(dir)
  const manifest = path.join(folder, 'manifest.json')
  const entry = path.join(folder, 'index.js')
  fs.writeFileSync(manifest, JSON.stringify({ ...worker, ...hostPlugin }))
  fs.writeFileSync(entry, 'function activate() {}')
  const [p] = await registry.manage(
    { action: 'developer' },
    {
      ...accept,
      showOpenDialog: async () => ({ filePaths: [folder] }),
    },
  )
  const grant = registry.grantHost(p.digest, login)
  const reload = { action: 'reload', id: p.id }
  assert.deepEqual((await registry.manage(reload))[0].hostGrants, [grant])
  fs.writeFileSync(entry, 'function activate() { return 1 }')
  const [changed] = await registry.manage(reload)
  assert.deepEqual(changed.hostGrants, [])
  assert.throws(() => registry.grantHost(p.digest, login), /变化/)
  registry.grantHost(changed.digest, login)
  fs.writeFileSync(
    manifest,
    JSON.stringify({ ...worker, ...hostPlugin, host: { files: ['/proc/uptime'] } }),
  )
  const [expanded] = await registry.manage(reload)
  assert.deepEqual(expanded.hostGrants, [])
  registry.grantHost(expanded.digest, login)
  await registry.manage({ action: 'remove', id: p.id })
  const [reinstalled] = await registry.manage(install(pack(hostPlugin)), accept)
  assert.deepEqual(reinstalled.hostGrants, [])
})

test('only the exact preinstalled build package skips host consent after enablement', async (t) => {
  const dir = temp(t)
  const bytes = pack(hostPlugin)
  const bundled = [bytes.toString()]
  const registry = createPlugins(dir, bundled)
  const [p] = registry.status()
  assert.equal(p.enabled, false)
  assert.equal(p.trustedHost, true)
  const confirm = t.mock.fn(accept.showMessageBox)
  await registry.manage({ action: 'enable', id: p.id, enabled: true }, { showMessageBox: confirm })
  assert.match(confirm.mock.calls[0].arguments[1].detail, /所有 SSH 连接/)
  assert.throws(() => registry.grantHost(p.digest, login))
  assert.equal(createPlugins(dir, bundled).status()[0].trustedHost, true)
  assert.equal(createPlugins(dir).status()[0].trustedHost, false)
  const envelope = [pack(hostPlugin, { metadata: 1 }).toString()]
  assert.equal(createPlugins(dir, envelope).status()[0].trustedHost, false)
  const changed = [pack({ ...hostPlugin, script: 'function activate() { return 1 }' }).toString()]
  assert.equal(createPlugins(dir, changed).status()[0].trustedHost, false)
  const [manual] = await registry.manage(install(bytes), { showMessageBox: confirm })
  assert.equal(manual.bundled, false)
  assert.equal(manual.trustedHost, false)
  assert.deepEqual(manual.hostGrants, [])
  assert.match(confirm.mock.calls[1].arguments[1].detail, /撤销授权/)
  assert.equal(createPlugins(dir, bundled).status()[0].trustedHost, false)
})

test('metadata-only plugins and unrelated ordinary workers cannot store remote access', async (t) => {
  const registry = createPlugins(temp(t))
  const [metadata] = await registry.manage(install(pack({ permissions: ['host.read'] })), accept)
  assert.throws(() => registry.grantHost(metadata.digest, login))
  const [ordinary] = await registry.manage(install(pack()), accept)
  assert.equal(ordinary.trustedHost, undefined)
  assert.equal(ordinary.hostGrants, undefined)
  assert.throws(() => registry.grantHost(ordinary.digest, login))
})

test('damaged authorization records fail closed and forgetting a login clears every plugin', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir)
  await registry.manage(install(pack(hostPlugin)), accept)
  const plugins = await registry.manage(install(pack({ ...hostPlugin, id: 'second' })), accept)
  for (const { digest } of plugins) {
    assert.throws(() => registry.grantHost(digest, { ...login, sshPort: -1 }))
    registry.grantHost(digest, login)
    registry.grantHost(digest, { ...login, user: 'other' })
  }
  assert.equal(registry.forgetHost(login), true)
  assert.equal(registry.forgetHost(login), false)
  for (const item of createPlugins(dir).status()) {
    assert.equal(item.hostGrants.length, 1)
    assert.equal(item.hostGrants[0].user, 'other')
  }
  const index = path.join(dir, 'plugins', 'index.json')
  const rows = JSON.parse(fs.readFileSync(index))
  rows[0].hostAccess.digest = plugins[1].digest
  rows[0].bundled = true
  rows[1].hostAccess.grants[0].sshPort = 65536
  fs.writeFileSync(index, JSON.stringify(rows))
  for (const p of createPlugins(dir).status()) {
    assert.equal(p.trustedHost, false)
    assert.deepEqual(p.hostGrants, [])
  }
})

test('only approval packages can be native and legacy envelope fields do not change capabilities', () => {
  assert.equal(verifyPackage(pack({ ...native, api: 1 })).info.runtime, 'native')
  assert.throws(() => verifyPackage(pack({ runtime: 'native' })), /不兼容/)
  assert.throws(() => verifyPackage(pack({ id: 'permission-review' })), /不兼容/)
  assert.throws(() => verifyPackage(pack({ api: 1 })), /不兼容/)
  assert.throws(() => verifyPackage(pack({ api: 3 })), /不兼容/)
  assert.throws(() => verifyPackage(Buffer.alloc(2 * 1024 * 1024 + 1)), /过大/)
  assert.throws(() => verifyPackage(Buffer.from('{}')), /无法识别/)
  for (const manifest of [worker, native])
    assert.deepEqual(
      verifyPackage(pack(manifest, { signature: 'legacy' })),
      verifyPackage(pack(manifest)),
    )
})

test('manual approval installs require confirmation and expose only native assets', async (t) => {
  for (const api of [1, 2]) {
    const dir = temp(t)
    const registry = createPlugins(dir)
    const bytes = pack({ ...native, api, css: '.approval{}' })
    const dialog = {
      showMessageBox: t.mock.fn(async (_win, options) => {
        assert.equal(options.type, 'warning')
        assert.equal(options.defaultId, 0)
        assert.equal(options.cancelId, 0)
        assert.match(options.detail, /信任/)
        assert.match(options.detail, /原生|客户端界面/)
        assert.match(options.detail, /批准|审批/)
        return { response: 1 }
      }),
    }
    const [installed] = await registry.manage(install(bytes), dialog)
    assert.equal(dialog.showMessageBox.mock.callCount(), 1)
    assert.equal(installed.runtime, 'native')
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

test('approval updates require consent and stay hash-bound', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir)
  const [original] = await registry.manage(install(pack(native)), accept)
  const update = { ...install(pack({ ...native, version: '2.0.0' })), id: native.id }
  const decline = t.mock.fn(async () => ({ response: 0 }))
  await registry.manage(update, { showMessageBox: decline })
  assert.equal(decline.mock.callCount(), 1)
  const [, prompt] = decline.mock.calls[0].arguments
  assert.equal(prompt.type, 'warning')
  assert.equal(prompt.defaultId, 0)
  assert.match(prompt.detail, /替换已安装/)
  assert.match(prompt.detail, /批准/)
  assert.deepEqual(createPlugins(dir).status(), [original])
  const [updated] = await registry.manage(update, accept)
  assert.equal(updated.version, '2.0.0')
  assert.deepEqual(updated.pins, original.pins)
  const restored = createPlugins(dir)
  assert.deepEqual(restored.status(), [updated])
  const route = '/plugin/' + updated.digest + '.js'
  assert.ok(restored.asset(route))
  assert.equal(restored.asset('/plugin/' + original.digest + '.js'), undefined)
  const [{ file }] = JSON.parse(fs.readFileSync(path.join(dir, 'plugins', 'index.json')))
  fs.writeFileSync(path.join(dir, 'plugins', file), pack({ ...native, script: 'edited()' }))
  const damaged = createPlugins(dir)
  assert.ok(damaged.status()[0].problem)
  assert.equal(damaged.asset(route), undefined)
})

test('native files cannot silently migrate or load as development directories', async (t) => {
  const dir = temp(t)
  const bytes = pack({ ...native, api: 1 }, { signature: 'legacy' })
  fs.writeFileSync(path.join(dir, 'permission.chamber-plugin'), bytes)
  const registry = createPlugins(dir)
  assert.match(registry.status()[0].problem, /从文件安装/)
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

test('an installed API 1 package keeps toolbar and enable choices through updates', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir)
  const [old] = await registry.manage(install(pack({ ...native, api: 1 })), accept)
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
  assert.match(msg[0].detail, /信任/)
  assert.match(msg[0].detail, /保存插件数据/)
  assert.equal(item.script, undefined)
  assert.match(registry.worker(item.digest), /activate/)
  assert.equal(registry.asset('/plugin/' + item.digest + '.js'), undefined)
  await registry.manage({ id: item.id, action: 'pin', command: 'report', pinned: true })
  await registry.manage({ id: old.id, action: 'pin', command: 'controls', pinned: false })
  await registry.manage({ id: old.id, action: 'enable', enabled: false })
  assert.equal(registry.asset('/plugin/' + old.digest + '.js'), undefined)
  await registry.manage(install(pack({ ...native, version: '1.1.0' })), dialog)
  assert.match(msg[1].detail, /替换已安装/)
  const restored = createPlugins(dir)
  const [fresh, extra] = restored.status()
  assert.equal(fresh.version, '1.1.0')
  assert.deepEqual(fresh.pins, [])
  assert.deepEqual(extra.pins, ['report'])
  assert.equal(fresh.enabled, false)
  await restored.manage({ id: fresh.id, action: 'enable', enabled: true })
  assert.ok(restored.asset('/plugin/' + fresh.digest + '.js'))
  assert.equal(restored.asset('/plugin/' + old.digest + '.js'), undefined)
  await restored.manage({ action: 'remove', id: fresh.id })
  assert.deepEqual(createPlugins(dir).status(), [extra])
})

test('legacy registry entries accept confirmed updates with matching plugin IDs', async (t) => {
  const dir = temp(t)
  const [original] = await createPlugins(dir).manage(
    install(pack({}, { signature: 'legacy' })),
    accept,
  )
  const index = path.join(dir, 'plugins', 'index.json')
  const [entry] = JSON.parse(fs.readFileSync(index))
  fs.writeFileSync(index, JSON.stringify([{ ...entry, signed: true }]))
  const registry = createPlugins(dir)
  assert.deepEqual(registry.status(), [original])
  assert.equal(Object.hasOwn(original, 'signed'), false)
  await assert.rejects(
    registry.manage({ ...install(pack({ id: 'another' })), id: worker.id }, accept),
    /不一致/,
  )
  const update = install(pack({ version: '2.0.0' }))
  await registry.manage(update, {
    showMessageBox: async () => ({ response: 0 }),
  })
  await registry.manage({ action: 'install' }, { showOpenDialog: async () => ({ canceled: true }) })
  assert.deepEqual(createPlugins(dir).status(), [original])
  const [updated] = await registry.manage(update, accept)
  assert.equal(updated.version, '2.0.0')
  assert.deepEqual(createPlugins(dir).status(), [updated])
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(index))[0], 'signed'), false)
})

test('corrupt packages never leak code, damage stays isolated, original bytes remain recoverable', async (t) => {
  const dir = temp(t)
  const registry = createPlugins(dir)
  const [first] = await registry.manage(install(pack()), accept)
  const both = await registry.manage(install(pack(native)), accept)
  const index = path.join(dir, 'plugins', 'index.json')
  const [{ file }] = JSON.parse(fs.readFileSync(index))
  const copy = path.join(dir, 'plugins', file)
  fs.writeFileSync(copy, pack({ script: 'function activate() { throw Error("edited") }' }))
  const damaged = createPlugins(dir)
  assert.ok(damaged.status()[0].problem)
  assert.equal(damaged.worker(first.digest), undefined)
  assert.ok(damaged.asset('/plugin/' + both[1].digest + '.js'))
  fs.writeFileSync(copy, pack())
  assert.deepEqual(createPlugins(dir).status(), both)
  fs.writeFileSync(index, 'corrupt')
  const corrupt = createPlugins(dir)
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
