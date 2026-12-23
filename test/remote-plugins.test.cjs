'use strict'
const assert = require('node:assert/strict')
const test = require('node:test')
const { createHash } = require('node:crypto')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createPlugins, verifyPackage } = require('../desktop/plugins.cjs')
const { readWorker, archive } = require('../plugin-sdk/pack.cjs')
const {
  commandName,
  projectCommands,
  editableProjectConfig,
} = require('../desktop/remote-metadata.cjs')
const { remoteManager, deployment } = require('../desktop/remote-plugins.cjs')
const source = readWorker(path.resolve(__dirname, '../modules/context-images'))
const pkg = verifyPackage(archive(source))
const rules = { limits: { 'vendor/models/vision': 3, 'other/text': 1 } }
const marker = (desc) => ({ name: commandName(source.id), description: desc })

test('only a declared Worker companion can be packaged, never exposed or run locally', async (t) => {
  const bytes = archive({ ...source, serverScript: 'throw Error("not evaluated")' })
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-package-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const plugins = createPlugins(folder)
  const [info] = await plugins.manage(
    { action: 'install', bytes },
    {
      showMessageBox: async (_, p) => {
        assert.match(p.detail, /远端项目/)
        return { response: 1 }
      },
    },
  )
  assert.equal(info.serverScript, undefined)
  assert.equal(plugins.worker(info.digest), source.script)
  assert.equal(plugins.asset('/plugin/' + info.digest + '.js'), undefined)
  assert.equal(
    createPlugins(folder).serverPackage(info.digest).serverScript,
    'throw Error("not evaluated")',
  )
  const home = path.join(folder, 'plugins')
  const [{ file }] = JSON.parse(fs.readFileSync(path.join(home, 'index.json')))
  fs.writeFileSync(path.join(home, file), bytes.toString().replace('evaluated', 'altered'))
  assert.equal(createPlugins(folder).serverPackage(info.digest), undefined)
  for (const patch of [
    { server: undefined },
    { serverScript: '' },
    { serverScript: '(' },
    { server: { entry: '../server.js' } },
    { server: { entry: 'server.js', imageLimitKey: 'missing' } },
    { runtime: 'native', id: 'permission-review' },
    { api: 1, id: 'permission-review' },
  ])
    assert.throws(() => verifyPackage(archive({ ...source, ...patch })))
})
test('model limits are bounded JSON, hidden from slash commands and matched by provider/model', () => {
  const other = { name: 'other', description: 'other' }
  const { header } = deployment(pkg, rules)
  const smaller = deployment(pkg, { limits: { 'vendor/models/vision': 2 } })
  const { visible, imageLimits } = projectCommands([other, marker(header), marker(smaller.header)])
  assert.deepEqual(visible, [other])
  assert.equal(imageLimits.get('vendor/models/vision'), 2)
  assert.equal(imageLimits.get('other/text'), 1)
  assert.equal(imageLimits.has('vendor/text'), false)
  for (const key of ['a', 'b/', '/b', 'x/a\nfoo', 'x/test\u2028alert(1)'])
    assert.throws(() => deployment(pkg, { limits: { [key]: 1 } }))
  for (const n of ['1', -1, 0, 0.5, 10000, NaN, true])
    assert.throws(() => deployment(pkg, { limits: { 'vendor/m': n } }))
  assert.throws(() => deployment(pkg, { limits: {}, source: 'x' }))
  assert.equal(projectCommands([marker('// chamber-server-v1 invalid')]).imageLimits.size, 0)
})
test('runtime commands and discovered files do not become permanent project settings', () => {
  const command = marker(deployment(pkg, rules).header)
  const ordinary = { review: { description: 'keep' } }
  const config = {
    command: { [command.name]: command, ...ordinary },
    plugin: [
      'existing',
      'file:///a%20b/.opencode/plugins/chamber-context-images@' +
        pkg.info.digest.slice(0, 16) +
        '.js',
    ],
  }
  assert.deepEqual(editableProjectConfig(config, '/a b'), {
    command: ordinary,
    plugin: ['existing'],
  })
  assert.equal(config.plugin.length, 2)
})

function setup() {
  const directory = '/demo project'
  const empty = { hash: null, header: null, writable: true }
  const ctx = {
    file: empty,
    current: pkg,
    marker: null,
    session: {},
    ptys: [],
    ok: true,
    approve: true,
    disposals: 0,
    writes: 0,
  }
  const gateway = {
    async pluginRequest(dir, route) {
      assert.equal(dir, directory)
      switch (route) {
        case '/path':
          return { directory: ctx.path || directory }
        case '/command':
          return ctx.marker ? [marker(ctx.marker)] : []
        case '/session/status':
          return ctx.session
        case '/pty':
          return ctx.ptys
        case '/instance/dispose':
          ctx.disposals++
          if (ctx.fail) throw Error('network')
          if (!ctx.skip) ctx.marker = ctx.file.header
          return true
        default:
          throw Error('unexpected route')
      }
    },
  }
  const ssh = {
    async pluginFile(request) {
      assert.equal(request.directory, directory)
      assert.equal(request.id, source.id)
      if (request.action === 'check') return ctx.file
      ctx.writes++
      assert.equal(request.expected, ctx.file.hash)
      if (ctx.startTask) ctx.session = { s: { type: 'busy' } }
      if (request.action === 'remove') return (ctx.file = empty)
      const text = request.source
      const hash = createHash('sha256').update(text).digest('hex')
      assert.ok(text.includes(ctx.current.serverScript))
      return (ctx.file = { hash, header: text.split('\n', 1)[0], writable: true })
    },
  }
  const store = {
    settings(key, { value }) {
      assert.equal(key, 'remote:deployments')
      if (value) ctx.record = value
      return { value: ctx.record }
    },
  }
  const plugins = {
    serverPackage: (d) => (!ctx.uninstalled && d === ctx.current.info.digest ? ctx.current : null),
  }
  const confirm = async (options) => {
    assert.equal(options.defaultId, 0)
    assert.match(options.detail, /me@local/)
    assert.ok(options.detail.includes(directory + '/.opencode/plugins/chamber-context-images@'))
    ctx.onConfirm?.()
    return ctx.approve
  }
  const manage = remoteManager({ ssh, store, confirm, plugins })
  ctx.do = (operation, patch = {}) =>
    manage(
      {
        operation,
        directory,
        expected: ctx.file.hash,
        digest: ctx.current.info.digest,
        settings: rules,
        ...patch,
      },
      {
        profile: { id: 'account', host: 'local', user: 'me' },
        version: '1.15.13',
        gateway,
        valid: () => ctx.ok,
      },
    )
  return ctx
}

test('read-only detection, confirmed install, changed rules, package upgrade and independent removal', async () => {
  const ctx = setup()
  const before = await ctx.do('check')
  assert.equal(before.hash, null)
  assert.equal(ctx.writes, 0)
  ctx.approve = false
  assert.deepEqual(await ctx.do('install'), { canceled: true })
  assert.equal(ctx.writes, 0)
  ctx.approve = true
  const installed = await ctx.do('install', { source: 'should be ignored' })
  assert.equal(installed.loaded, true)
  assert.equal(installed.hash, deployment(pkg, rules).hash)
  assert.deepEqual((await ctx.do('check')).settings, rules)
  await assert.rejects(ctx.do('install', { expected: null }), /变化/)
  ctx.current = verifyPackage(archive({ ...source, version: '1.1.0' }))
  assert.equal((await ctx.do('check')).current, false)
  const changed = await ctx.do('install', { settings: { limits: {} } })
  assert.equal(changed.version, '1.1.0')
  assert.notEqual(changed.hash, installed.hash)
  assert.equal((await ctx.do('remove')).loaded, false)
  assert.equal(ctx.disposals, 3)
  assert.equal(ctx.file.hash, null)
})
test('aborts stale projects, package switches, busy sessions and live terminals without writing', async () => {
  for (const patch of [
    { ok: false },
    { path: '/wrong' },
    { ptys: [{ status: 'running' }] },
    { session: { s: { type: 'retry' } } },
  ]) {
    const ctx = Object.assign(setup(), patch)
    await assert.rejects(ctx.do('install'))
    assert.equal(ctx.writes, 0)
  }
  const ctx = setup()
  ctx.onConfirm = () => {
    ctx.current = verifyPackage(archive({ ...source, version: '1.1.0' }))
  }
  await assert.rejects(ctx.do('install'), /变化/)
  assert.equal(ctx.writes, 0)
  assert.equal(ctx.disposals, 0)
})
test('unmanaged or altered files cannot be overwritten or uninstalled even with a matching header', async () => {
  const ctx = setup()
  await ctx.do('install')
  ctx.file.hash = 'a'.repeat(64)
  assert.equal((await ctx.do('check')).conflict, true)
  for (const op of ['remove', 'reload', 'install']) await assert.rejects(ctx.do(op), /同名文件/)
  assert.equal(ctx.writes, 1)
})
test('a local uninstall leaves only check, reload and remove available for a verified deployment', async () => {
  const ctx = setup()
  await ctx.do('install')
  ctx.uninstalled = true
  const [receipt] = await ctx.do('list')
  assert.equal(receipt.digest, pkg.info.digest)
  assert.equal(receipt.serverScript, undefined)
  assert.equal((await ctx.do('check')).loaded, true)
  await assert.rejects(ctx.do('install'), /无效/)
  assert.equal((await ctx.do('remove')).hash, null)
  assert.deepEqual(await ctx.do('list'), [])
})
test('reports pending reload when a task starts during upload or the server cannot reload', async () => {
  const ctx = setup()
  ctx.startTask = true
  const installed = await ctx.do('install')
  assert.equal(installed.loaded, false)
  assert.match(installed.warning, /空闲/)
  assert.equal(ctx.disposals, 0)
  ctx.startTask = false
  ctx.session = {}
  assert.equal((await ctx.do('reload')).loaded, true)
  ctx.skip = true
  assert.equal((await ctx.do('install', { settings: { limits: {} } })).loaded, false)
  ctx.fail = true
  const removed = await ctx.do('remove')
  assert.equal(removed.loaded, true)
  assert.match(removed.warning, /未重新加载/)
})

test('attachment preflight accounts for project references and command-specific models', async () => {
  const { exceedsImageLimit } = await import('../renderer/image-limits.mjs')
  const d = {
    imageLimits: new Map([['vendor/vision', 1]]),
    commands: [
      { name: 'limited', agent: 'vision' },
      { name: 'unlimited', model: 'vendor/wide' },
    ],
    agent: [{ name: 'vision', model: { providerID: 'vendor', modelID: 'vision' } }],
  }
  const files = [
    { mime: 'image/png' },
    { mime: 'text/plain', filename: 'assets/Pic.JPEG', url: 'file:///work/Pic.JPEG' },
  ]
  assert.equal(exceedsImageLimit(d, { files, model: 'vendor/vision' }), 1)
  assert.equal(exceedsImageLimit(d, { files, model: 'vendor/vision' }, 'unlimited'), undefined)
  assert.equal(exceedsImageLimit(d, { files, model: 'vendor/wide' }, 'limited'), 1)
  assert.equal(
    exceedsImageLimit(d, { files: files.slice(0, 1), model: 'vendor/vision' }),
    undefined,
  )
})
