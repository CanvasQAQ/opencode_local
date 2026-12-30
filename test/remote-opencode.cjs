'use strict'

// Optional integration test with an installed OpenCode 1.x. Only an isolated home,
// a temporary project, generated password and a mock loopback provider are used.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { spawn, spawnSync } = require('node:child_process')
const http = require('node:http')
const { once } = require('node:events')
const { setTimeout: pause } = require('node:timers/promises')
const { archive, readWorker } = require('../plugin-sdk/pack.cjs')
const { createPlugins } = require('../desktop/plugins.cjs')
const { createStore } = require('../desktop/store.cjs')
const { createGateway } = require('../desktop/gateway.cjs')
const { remoteManager } = require('../desktop/remote-plugins.cjs')
const { pluginInput, pluginResult } = require('../desktop/remote-files.cjs')
const { resolveRequest } = require('../modules/auto-approval/request.cjs')
const { normalizeRules } = require('../modules/auto-approval/rules.cjs')
const { startApproval } = require('../modules/auto-approval/runner.cjs')

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const requests = []
const shellCases = [
  { prompt: 'probe pwd', command: 'pwd', approve: true },
  { prompt: 'probe pipe', command: 'pwd | cat', approve: false },
]
async function respond(req, res) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const { model, messages } = JSON.parse(Buffer.concat(chunks))
  const images = messages.flatMap((m) => m.content).filter((p) => p?.type === 'image_url').length
  requests.push([model, images])
  console.log('Mock provider:', model, images)
  if (model === 'limited' && images > 2) {
    return res
      .writeHead(400, { 'content-type': 'application/json' })
      .end(
        JSON.stringify({ error: { message: 'maximum two images', type: 'invalid_request_error' } }),
      )
  }
  const prompt = messages.some((m) => m.role === 'tool') ? '' : JSON.stringify(messages)
  const shell = shellCases.find((probe) => prompt.includes(probe.prompt))
  const tool = shell ? 'bash' : prompt.includes('probe tool') ? 'read' : null
  const args = shell
    ? { command: shell.command, description: shell.prompt }
    : { filePath: 'sample.png' }
  const delta = tool
    ? {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'call_' + tool,
            type: 'function',
            function: { name: tool, arguments: JSON.stringify(args) },
          },
        ],
      }
    : { role: 'assistant', content: 'OK' }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const finish_reason of [null, tool ? 'tool_calls' : 'stop']) {
    const packet = {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 123,
      model,
      choices: [{ index: 0, delta: finish_reason ? {} : delta, finish_reason }],
    }
    res.write('data: ' + JSON.stringify(packet) + '\n\n')
  }
  res.end('data: [DONE]\n\n')
}
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
function environment(root, mock) {
  const model = {
    attachment: true,
    modalities: { input: ['text', 'image'], output: ['text'] },
    limit: { context: 64000, output: 4000 },
  }
  const config = {
    permission: { bash: 'ask' },
    provider: {
      localtest: {
        name: 'Local',
        npm: '@ai-sdk/openai-compatible',
        options: { baseURL: 'http://127.0.0.1:' + mock + '/v1', apiKey: 'mock' },
        models: { limited: { name: 'limited', ...model }, wide: { name: 'wide', ...model } },
      },
    },
    enabled_providers: ['localtest'],
    model: 'localtest/limited',
    small_model: 'localtest/wide',
    share: 'disabled',
    agent: { title: { disable: true }, summary: { disable: true } },
  }
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: root,
    OPENCODE_TEST_HOME: root,
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_SERVER_PASSWORD: randomUUID(),
  }
  for (const k of [
    'MODELS_FETCH',
    'DEFAULT_PLUGINS',
    'AUTOUPDATE',
    'LSP_DOWNLOAD',
    'EXTERNAL_SKILLS',
    'CLAUDE_CODE',
    'SHARE',
  ])
    env['OPENCODE_DISABLE_' + k] = '1'
  for (const k of ['CACHE', 'DATA', 'CONFIG', 'STATE'])
    env['XDG_' + k + '_HOME'] = path.join(root, k.toLowerCase())
  // Our plugin has no imports. Avoid background npm installation in the fixture.
  for (const folder of ['config/opencode', '.config/opencode', '.opencode', 'project/.opencode']) {
    const dir = path.join(root, folder)
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true })
    const pkg = { dependencies: { '@opencode-ai/plugin': '1.15.13' } }
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg))
    fs.writeFileSync(
      path.join(dir, 'package-lock.json'),
      JSON.stringify({ lockfileVersion: 3, packages: { '': pkg } }),
    )
  }
  return env
}
async function checkApproval(call, directory, { command, approve }) {
  let item
  for (let i = 0; i < 100 && !item; i++) {
    await pause(80)
    item = (await call('/permission')).find((p) => p.permission === 'bash')
  }
  assert.ok(item, 'Expected a bash request for ' + command)
  const replies = []
  const api = (route, { body, signal } = {}) => {
    if (body) replies.push(body)
    return call(route, body, signal)
  }
  assert.equal((await resolveRequest(item, api))?.metadata.command, command)
  // Some servers expose the same patterns for "pwd | cat" and "pwd && cat".
  // Both commands are allowed individually, but the pipe must remain manual.
  const rules = normalizeRules({
    enabled: true,
    readOnlyCommands: false,
    compound: true,
    commands: ['pwd', 'cat'],
  })
  const records = []
  const job = startApproval({
    api,
    item,
    directory,
    rules,
    attempts: new Map(),
    record: (r) => records.push(r),
    reconcile() {},
    update() {},
  })
  await job?.promise
  assert.deepEqual(replies, approve ? [{ reply: 'once' }] : [])
  if (approve) assert.equal(records[0]?.id, item.id)
  else await call('/permission/' + item.id + '/reply', { reply: 'reject' })
}
async function run() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-remote-')))
  const directory = path.join(root, 'project')
  const mock = http.createServer(respond)
  const reserve = http.createServer()
  let server, gateway
  try {
    const env = environment(root, await listen(mock))
    fs.writeFileSync(path.join(directory, 'sample.png'), Buffer.from(png, 'base64'))
    const port = await listen(reserve)
    reserve.close()
    const origin = 'http://127.0.0.1:' + port
    const headers = {
      Authorization:
        'Basic ' + Buffer.from('opencode:' + env.OPENCODE_SERVER_PASSWORD).toString('base64'),
    }
    server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
      env,
      cwd: directory,
      stdio: 'ignore',
    })
    let failed
    server.once('error', (err) => {
      failed = err
    })
    const call = async (route, body, signal = AbortSignal.timeout(18000)) => {
      const response = await fetch(origin + route, {
        signal,
        headers: { ...headers, 'content-type': 'application/json' },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      })
      assert.equal(response.status, 200, route)
      return response.json()
    }
    let health
    for (let i = 0; i < 100 && !health; i++) {
      if (failed) throw failed
      await pause(100)
      health = await call('/global/health').catch(() => null)
    }
    assert.ok(health?.healthy, 'OpenCode Server did not start')
    console.log('OpenCode', health.version)
    gateway = createGateway({ origin, headers })
    const sample = 'download test\n'.repeat(32768)
    const target = path.join(root, 'saved.txt')
    fs.writeFileSync(path.join(directory, 'sample.txt'), sample)
    const progress = []
    await gateway.download(
      directory,
      'sample.txt',
      () => target,
      (event) => progress.push(event),
    )
    const saved = fs.readFileSync(target, 'utf8')
    if (saved !== sample) {
      // Some older /file/content versions trim the final newline themselves.
      const query = new URLSearchParams({ directory, path: 'sample.txt' })
      const legacy = await call('/file/content?' + query)
      assert.equal(legacy.content, sample.trimEnd())
      assert.equal(saved, legacy.content)
    }
    const { received, total } = progress.at(-1)
    assert.ok(received >= Buffer.byteLength(sample))
    if (total !== null) assert.equal(received, total)
    console.log('Verified file download and transfer progress', { received, total })
    const skills = '/skill?' + new URLSearchParams({ directory })
    const hasSkill = async () => (await call(skills)).some((s) => s.name === 'reload-probe')
    assert.equal(await hasSkill(), false)
    const skillDir = path.join(directory, '.opencode', 'skills', 'reload-probe')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: reload-probe\ndescription: Local reload test\n---\nTemporary test skill.\n',
    )
    assert.equal(await gateway.pluginRequest(directory, '/instance/dispose'), true)
    assert.equal(await hasSkill(), true)
    console.log('Verified project reload discovers a new skill')
    const store = createStore(root)
    const { profile } = store.prepare({ host: 'localhost', startService: false })
    store.remember(profile)
    store.workspace(profile.id, { directory, projects: [directory] })
    const plugins = createPlugins(root)
    const ssh = {
      pluginFile(request) {
        const r = spawnSync('python3', ['-I', '-'], {
          input: pluginInput(request),
          encoding: 'utf8',
          timeout: 8000,
        })
        return pluginResult(r.status, r.stdout, request)
      },
    }
    const manager = remoteManager({ store, plugins, ssh, confirm: async () => true })
    const pkg = readWorker(path.resolve(__dirname, '../modules/context-images'))
    const importPackage = async () =>
      (
        await plugins.manage(
          { action: 'install', bytes: archive(pkg) },
          { showMessageBox: async () => ({ response: 1 }) },
        )
      )[0].digest
    let digest = await importPackage()
    let expected = null
    const manage = async (operation, n) => {
      const result = await manager(
        {
          operation,
          directory,
          digest,
          expected,
          settings: { limits: { 'localtest/limited': n } },
        },
        { profile, gateway, version: health.version, valid: () => true },
      )
      expected = result.hash
      console.log(operation, result.version, result.loaded, result.warning || '')
      return result
    }
    assert.equal((await manage('check')).hash, null)
    const session = async () =>
      '/session/' + (await call('/session', { title: 'Plugin test' })).id + '/message'
    let route = await session()
    const turn = (text, n = 0, modelID = 'limited', noReply = false) =>
      call(route, {
        model: { providerID: 'localtest', modelID },
        noReply,
        parts: [
          { type: 'text', text },
          ...Array.from({ length: n }, (_, i) => ({
            type: 'file',
            filename: text + i + '.png',
            mime: 'image/png',
            url: 'data:image/png;base64,' + png,
          })),
        ],
      })
    await turn('old', 2, 'limited', true)
    await turn('recent', 1, 'limited', true)
    assert.equal((await turn('continue')).info.error?.data.statusCode, 400)
    assert.equal((await manage('install', 2)).loaded, true)
    assert.ok(!(await turn('continue after install')).info.error)
    await turn('switch', 0, 'wide')
    assert.equal((await manage('install', 1)).loaded, true)
    await turn('after rule update')
    assert.equal(
      (await call(route)).flatMap((m) => m.parts).filter((p) => p.type === 'file').length,
      3,
    )
    pkg.version = '1.0.1'
    digest = await importPackage()
    assert.equal((await manage('install', 2)).loaded, true)
    route = await session()
    await turn('probe tool', 2)
    assert.ok(
      (await call(route)).flatMap((m) => m.parts).some((p) => p.state?.attachments?.length === 1),
    )
    const removed = await manage('remove')
    assert.equal(removed.hash, null)
    assert.equal(removed.loaded, false)
    assert.equal((await turn('after uninstall')).info.error?.data.statusCode, 400)
    assert.deepEqual(requests, [
      ['limited', 3],
      ['limited', 2],
      ['wide', 3],
      ['limited', 1],
      ['limited', 2],
      ['limited', 2],
      ['limited', 3],
    ])
    console.log(
      'Verified project installation, updates, tool image limits, preserved history and uninstall',
    )
    for (const probe of shellCases) {
      route = await session()
      await Promise.all([turn(probe.prompt), checkApproval(call, directory, probe)])
    }
    console.log('Verified a single automatic approval and manual handling of a pipeline')
    // The desktop owns one global stream per tunnel. Verify directory routing
    // with the installed server as well as the deterministic Electron fixture.
    const { routeEvent } = await import('../renderer/host-events.mjs')
    const other = path.join(root, 'other')
    fs.mkdirSync(other)
    const events = new Map([
      [directory, []],
      [other, []],
    ])
    const projects = new Map(
      [...events].map(([dir, items]) => [
        dir,
        {
          directory: dir,
          d: { session: [] },
          event: (e) => items.push(e),
          recoverSoon() {},
        },
      ]),
    )
    const started = Promise.withResolvers()
    gateway.watch('', (kind, raw) => {
      if (kind === 'open') started.resolve()
      else if (kind === 'data') routeEvent(projects, JSON.parse(raw))
      else started.reject(Error('Expected a global event stream, got ' + kind))
    })
    await Promise.race([
      started.promise,
      pause(5000, null, { ref: false }).then(() => {
        throw Error('Event timeout')
      }),
    ])
    for (const dir of events.keys()) {
      const scope = '?' + new URLSearchParams({ directory: dir })
      const session = await call('/session' + scope, { title: 'Project routing test' })
      projects.get(dir).d.session.push(session)
      const request = call('/session/' + session.id + '/message' + scope, {
        model: { providerID: 'localtest', modelID: 'limited' },
        parts: [{ type: 'text', text: 'probe pipe' }],
      })
      await Promise.all([
        request,
        checkApproval((path, body, signal) => call(path + scope, body, signal), dir, shellCases[1]),
      ])
      const seen = (type) =>
        events.get(dir).some((e) => e.type === type && e.properties?.sessionID === session.id)
      for (let i = 0; i < 60 && !seen('session.idle'); i++) await pause(50)
      assert.ok(seen('permission.asked'))
      assert.ok(seen('session.idle'))
      for (const [key, items] of events)
        if (key !== dir) assert.ok(!items.some((e) => e.properties?.sessionID === session.id))
      if (dir === directory) {
        const sessionPath = '/session/' + session.id
        const original = await call(sessionPath + '/message' + scope)
        const before = requests.length
        const copy = await call(sessionPath + '/fork' + scope, {})
        const rows = await call('/session/' + copy.id + '/message' + scope)
        assert.deepEqual(
          rows.map((r) => r.info.role),
          original.map((r) => r.info.role),
        )
        const eventsForCopy = () =>
          events
            .get(dir)
            .filter(
              ({ properties: p }) =>
                (p?.sessionID || p?.info?.sessionID || p?.part?.sessionID) === copy.id,
            )
        const last = rows.at(-1)?.parts.at(-1)?.id
        for (
          let i = 0;
          i < 40 && last && !eventsForCopy().some((e) => e.properties.part?.id === last);
          i++
        )
          await pause(25)
        const counts = {}
        for (const event of eventsForCopy()) counts[event.type] = (counts[event.type] || 0) + 1
        console.log('Fork copied messages:', rows.length, 'events:', counts)
        assert.equal(requests.length, before, 'Forking must not request a new model completion')
      }
    }
    gateway.watch('', null)
    console.log('Verified per-directory permissions and task completion on one global stream')
  } finally {
    gateway?.close()
    if (server?.pid && server.exitCode === null) {
      const exited = once(server, 'exit')
      server.kill()
      const timer = setTimeout(() => server.kill('SIGKILL'), 2500)
      await exited
      clearTimeout(timer)
    }
    mock.close()
    mock.closeAllConnections()
    reserve.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
