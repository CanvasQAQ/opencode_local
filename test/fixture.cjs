'use strict'
// In-memory, loopback-only development fixture. Never starts SSH or a shell.
const http = require('node:http')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const { commandName } = require('../desktop/remote-metadata.cjs')

const home = '/work/demo'
const model = { providerID: 'demo', modelID: 'code' }
const defaultProviders = {
  providers: [
    {
      id: 'demo',
      name: '示例服务',
      models: {
        extra: { id: 'extra', name: 'Extra', variants: { custom: {} } },
        code: {
          ...model,
          id: 'code',
          name: '示例模型',
          limit: { context: 64000, output: 8192 },
          cost: { input: 2, output: 5 },
          variants: { low: {}, medium: {}, high: {}, xhigh: {} },
          capabilities: { reasoning: true, attachment: true },
        },
      },
    },
    {
      id: 'local',
      name: 'Local',
      models: {
        fast: { id: 'fast', name: 'Fast' },
        preview: { id: 'preview', name: 'Preview', variants: { minimal: {}, high: {} } },
      },
    },
  ],
  default: { demo: 'code' },
}
const diff = [
  {
    file: 'README.md',
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1 +1 @@\n-# Demo\n+# Demo project\n',
  },
]
const files = {
  'README.md': '# Demo project\n',
  'src/index.js': 'export const hello = "Hello, world!"\n',
}
const png = () =>
  require('node:fs').readFileSync(require('node:path').join(__dirname, '../assets/icon.png'))

async function startFixture({ pauseDownload, chunkedDownload, skill, pauseHistory } = {}) {
  const providers = structuredClone(defaultProviders)
  const requests = [],
    projects = new Map(),
    streams = new Map(),
    timers = new Set(),
    sockets = new Set()
  let seq = 0
  let missingAttempts = 0
  let nextFork
  const id = (prefix) => prefix + '_' + String(++seq).padStart(6, '0')
  function emit(directory, type, properties) {
    for (const [res, sub] of streams) {
      if (sub.directory !== directory && !sub.global) continue
      const payload = { id: id('evt'), type, properties }
      res.write('data: ' + JSON.stringify(sub.global ? { directory, payload } : payload) + '\n\n')
    }
  }
  function init(directory) {
    const db = {
      sessions: new Map(),
      status: {},
      permission: [],
      question: [],
      ptys: new Map(),
      plugins: new Map(),
      markers: [],
    }
    projects.set(directory, db)
    return db
  }
  function session(directory, params = {}, demo = false, now = Date.now()) {
    const info = {
      id: demo ? 'ses_demo' : id('ses'),
      slug: 'demo',
      version: '1.19.6',
      directory,
      projectID: 'test',
      title: params.title || '新建会话',
      time: { created: now, updated: now },
      parentID: params.parentID,
      permission: params.permission,
    }
    const s = { info, history: [] }
    projects.get(directory).sessions.set(info.id, s)
    emit(directory, 'session.created', { sessionID: info.id, info })
    return s
  }
  function add(s, role, text, messageID = id('msg')) {
    const { directory, id: sessionID } = s.info
    const info = {
      id: messageID,
      sessionID,
      role,
      agent: 'build',
      time: { created: Date.now() + s.history.length },
    }
    if (role === 'user') info.model = model
    else
      Object.assign(info, {
        ...model,
        parentID: s.history.findLast((row) => row.info.role === 'user')?.info.id,
        path: { cwd: directory, root: directory },
        mode: 'build',
        cost: 0,
        tokens: {
          total: 128,
          input: 100,
          output: 28,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
      })
    const part = { id: id('prt'), type: 'text', sessionID, messageID, text }
    s.history.push({ info, parts: [part] })
    emit(directory, 'message.updated', { sessionID, info })
    emit(directory, 'message.part.updated', {
      sessionID,
      part,
      time: Date.now(),
    })
    return { info, part }
  }
  function state(s, type) {
    const { directory, id: sessionID } = s.info
    const status = { type }
    projects.get(directory).status[sessionID] = status
    emit(directory, 'session.status', { sessionID, status })
    if (type === 'idle') emit(directory, 'session.idle', { sessionID })
  }
  function finish(s, text) {
    const { directory, id: sessionID } = s.info
    let { info, part } = add(s, 'assistant', '')
    const explain = text === '这个项目的入口文件导出了什么？'
    if (explain) {
      const start = Date.now()
      Object.assign(part, {
        type: 'reasoning',
        text: '检查入口文件的导出声明。',
        time: { start, end: start + 80 },
      })
      emit(directory, 'message.part.updated', { sessionID, part, time: start })
    }
    if (text === '生成一张测试图') {
      text = [
        '结果保存在 /tmp/报告 01.png。',
        '[查看原图](file:///tmp/%E6%8A%A5%E5%91%8A%2001.png)',
        '源文件 `src/index.js:1`，也可查看 [项目说明](README.md#L1)。',
      ].join('\n\n')
    }
    if (text === '展示附件') {
      const image = {
        type: 'file',
        id: id('prt'),
        mime: 'image/png',
        filename: '附件.png',
        sessionID,
        messageID: info.id,
        url: 'data:image/png;base64,' + png().toString('base64'),
      }
      const tool = {
        id: id('prt'),
        sessionID,
        messageID: info.id,
        type: 'tool',
        tool: 'render',
        state: {
          status: 'completed',
          input: {},
          output: '完成',
          attachments: [{ ...image, id: id('prt'), filename: '工具图.png' }],
        },
      }
      for (const extra of [image, tool]) {
        s.history.at(-1).parts.push(extra)
        emit(directory, 'message.part.updated', { sessionID, part: extra, time: Date.now() })
      }
    }
    if (explain || text.startsWith('复制片段测试 ')) {
      const call = (tool, input, output) => {
        const part = {
          id: id('prt'),
          type: 'tool',
          tool,
          sessionID,
          messageID: info.id,
          state: { status: 'completed', input, output },
        }
        s.history.at(-1).parts.push(part)
        emit(directory, 'message.part.updated', { sessionID, part, time: Date.now() })
      }
      call('read', { filePath: 'src/index.js' }, files['src/index.js'])
      if (explain) {
        // Each assistant step and the final answer refer to the same user request.
        const nextStep = (note) => {
          info.time.completed = Date.now()
          info.finish = 'tool-calls'
          emit(directory, 'message.updated', { sessionID, info })
          ;({ info, part } = add(s, 'assistant', note))
        }
        nextStep('我再核对一下导出的名称。')
        call('bash', { command: 'rg -n export src/index.js' }, '1:' + files['src/index.js'])
        nextStep('')
      }
    }
    const pieces = explain
      ? [
          '入口文件 [src/index.js](src/index.js) 只导出了一个常量 **hello**。\n\n',
          '```js\n' +
            files['src/index.js'] +
            '```\n\n这是具名导出，值为 “Hello, world!”。文件中没有默认导出。',
        ]
      : ['收到：', text]
    const timer = setInterval(() => {
      const delta = pieces.shift()
      part.text += delta
      emit(directory, 'message.part.delta', {
        sessionID,
        messageID: info.id,
        partID: part.id,
        field: 'text',
        delta,
      })
      if (!pieces.length) {
        clearInterval(timer)
        timers.delete(timer)
        info.time.completed = Date.now()
        info.finish = 'stop'
        emit(directory, 'message.part.updated', {
          sessionID,
          part,
          time: Date.now(),
        })
        emit(directory, 'message.updated', { sessionID, info })
        state(s, 'idle')
      }
    }, 90)
    timers.add(timer)
    s.timer = timer
  }
  function prompt(db, s, body) {
    const receipt = body.parts?.find((p) => p.metadata?.localConsultation)
    const text = body.command
      ? '/' + body.command + ' ' + body.arguments
      : body.parts
          ?.filter((p) => p.type === 'text' && !(receipt && p.synthetic))
          .map((p) => p.text)
          .join('') || '附件'
    add(s, 'user', text, body.messageID)
    if (receipt) {
      const row = s.history.at(-1)
      const part = { ...receipt, id: id('prt'), messageID: row.info.id, sessionID: s.info.id }
      row.parts.push(part)
      emit(s.info.directory, 'message.part.updated', { sessionID: s.info.id, part })
    }
    state(s, 'busy')
    const { directory, id: sessionID } = s.info
    if (
      [
        '请求审批',
        '长权限请求',
        '请求外部目录',
        '查询命令',
        '未匹配命令',
        '危险命令',
        '开发命令',
        '组合请求',
        '变更参数',
        '组合危险',
      ].includes(text)
    ) {
      const ask = {
        id: id('per'),
        sessionID,
        permission: 'read',
        patterns: ['README.md'],
        always: [],
        metadata: {},
      }
      if (text === '长权限请求')
        ask.patterns = Array.from({ length: 150 }, (_, i) => '/work/demo/long-path-' + i)
      if (text === '请求外部目录') {
        ask.permission = 'external_directory'
        ask.patterns = ['/work/shared/**']
      }
      if (text === '查询命令') {
        ask.permission = 'bash'
        ask.patterns = ['git status --short']
        ask.metadata.command = 'git status --short'
      }
      if (text === '危险命令' || text === '开发命令') {
        ask.permission = 'bash'
        ask.metadata.command = text === '危险命令' ? 'git reset --hard' : 'npm test'
        ask.patterns = [ask.metadata.command]
      }
      if (['组合请求', '变更参数', '组合危险'].includes(text)) {
        ask.permission = 'bash'
        ask.patterns = [
          'env CI=1 sample-tool check --file ' + (text === '变更参数' ? 'b' : 'a'),
          text === '组合危险' ? 'git reset --hard' : 'git status --short',
        ]
        ask.metadata.command = ask.patterns.join(' &&\n  ')
      }
      if (text === '未匹配命令') {
        ask.permission = 'bash'
        ask.patterns = ['example-tool check']
        ask.metadata.command = 'example-tool check'
      }
      // OpenCode 1.15 sends a tool reference and split patterns, without command metadata.
      if (['未匹配命令', '组合请求', '变更参数', '组合危险'].includes(text)) {
        const { info } = add(s, 'assistant', '')
        ask.tool = { messageID: info.id, callID: id('call') }
        const part = {
          ...ask.tool,
          sessionID,
          type: 'tool',
          tool: 'bash',
          id: id('prt'),
          state: {
            status: 'running',
            input: { command: ask.metadata.command, workdir: directory },
          },
        }
        ask.metadata = {}
        s.history.at(-1).parts.push(part)
        emit(directory, 'message.part.updated', { sessionID, part, time: Date.now() })
      }
      db.permission.push(ask)
      emit(directory, 'permission.asked', ask)
    } else if (text === '请提问') {
      const ask = {
        id: id('que'),
        sessionID,
        questions: [
          {
            header: '语言',
            question: '选择语言',
            options: ['中文', '英文'].map((label) => ({
              label,
              description: label,
            })),
          },
        ],
      }
      db.question.push(ask)
      emit(directory, 'question.asked', ask)
    } else if (text !== '长任务' && text !== '/review 等待追加') finish(s, text)
  }

  init(home)
  init('/work/other')
  const demo = session(home, { title: '示例会话' }, true)
  add(demo, 'user', '你好')
  const answer = add(demo, 'assistant', '已有回复')
  answer.info.tokens = { ...answer.info.tokens, total: 23680, input: 23200, output: 480 }
  answer.info.time.completed = Date.now()
  answer.info.finish = 'stop'
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const path = url.pathname,
      query = url.searchParams,
      requestedDirectory = query.get('directory') || home,
      directory = requestedDirectory === '/work/demo-link' ? home : requestedDirectory
    const db = projects.get(directory) || init(directory)
    const method = req.method
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}
    requests.push({ method, path, directory, body, url: req.url })
    function send(data, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    }
    const [resource, key, action] = path.slice(1).split('/')
    switch (path) {
      case '/session/private-session/message':
        return send({ code: 'ENOSPC', message: 'private-server-path' }, 500)
      case '/global/health':
        return send({ healthy: true, version: '1.19.6' })
      case '/event':
      case '/global/event':
        streams.set(res, { directory, global: path === '/global/event' })
        res.once('close', () => streams.delete(res))
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        return res.write('data: {"type":"server.connected","properties":{}}\n\n')
      case '/path':
        return send({
          directory,
          home,
          worktree: directory,
          state: home + '/.state',
          config: home + '/.config',
        })
      case '/project/current':
        return send({
          id: 'test',
          worktree: directory,
          vcs: 'git',
          sandboxes: [],
        })
      case '/project':
        return send(
          [...projects.keys()].map((worktree) => ({
            id: worktree,
            worktree,
            vcs: 'git',
            sandboxes: [],
          })),
        )
      case '/provider':
        return send({ all: providers.providers, connected: ['demo'], default: providers.default })
      case '/config':
        if (method === 'PATCH') return send(body)
        return send({ default_agent: 'build', model: 'demo/code' })
      case '/agent':
        return send([
          { name: 'build', mode: 'primary' },
          { name: 'plan', mode: 'primary' },
          { name: 'helper', mode: 'subagent', hidden: true },
        ])
      case '/config/providers':
        return send(providers)
      case '/command':
        return send([
          ...db.markers,
          {
            name: 'update',
            description: 'demo',
          },
          { name: 'review', description: '检查变更', template: 'demo', hints: [] },
        ])
      case '/instance/dispose':
        db.markers = [...db.plugins].map(([id, file]) => ({
          name: commandName(id),
          description: file.header,
          template: 'Show plugin status',
        }))
        return send(true)
      case '/skill':
        return send([{ name: skill?.() || 'lint', description: '检查格式' }])
      case '/lsp':
        return send([
          {
            id: 'js',
            name: 'TypeScript',
            root: directory,
            status: 'connected',
          },
        ])
      case '/formatter':
        return send([{ name: 'Prettier', extensions: ['js'], enabled: true }])
      case '/experimental/worktree/reset':
      case '/experimental/worktree':
        return send(method === 'GET' ? ['/work/tree'] : body)
      case '/mcp/test/disconnect':
      case '/mcp/test/connect':
      case '/vcs/apply':
      case '/project/git/init':
        return send(true)
      case '/mcp':
        return send({ test: { status: 'connected' } })
      case '/permission':
        return send(db.permission)
      case '/question':
        return send(db.question)
      case '/file': {
        const folder = query.get('path') || '.'
        const children =
          directory === '/work'
            ? ['demo', 'other']
            : folder === 'src'
              ? ['src/index.js']
              : ['README.md', 'src']
        return send(
          children.map((p) => ({
            path: p,
            name: p.split('/').pop(),
            absolute: directory + '/' + p,
            type: files[p] ? 'file' : 'directory',
            ignored: false,
          })),
        )
      }
      case '/api/fs/read/src/index.js': {
        if (query.get('location[directory]') !== home) return send({}, 400)
        const bytes = Buffer.from(files['src/index.js'])
        if (!chunkedDownload?.()) res.setHeader('Content-Length', bytes.length)
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        res.write(bytes.subarray(0, 12))
        await pauseDownload?.()
        return res.end(bytes.subarray(12))
      }
      case '/api/fs/read/output/chart.png':
        if (query.get('location[directory]') !== home) return send({}, 400)
        return res.writeHead(200, { 'Content-Type': 'image/png' }).end(png())
      case '/file/content':
        if (
          directory === '/tmp' &&
          (query.get('path') === '报告 01.png' ||
            (query.get('path') === 'missing.png' && missingAttempts++ > 0))
        )
          return send({
            type: 'text',
            encoding: 'base64',
            mimeType: 'image/png',
            content: png().toString('base64'),
          })
        return send({ type: 'text', content: files[query.get('path')] || '' })
      case '/find/file':
        return send(
          Object.keys(files).filter((p) =>
            p.toLowerCase().includes(query.get('query').toLowerCase()),
          ),
        )
      case '/find':
        return send([
          {
            path: { text: 'src/index.js' },
            lines: { text: files['src/index.js'] },
            line_number: 1,
          },
        ])
      case '/find/symbol':
        return send([
          {
            name: 'hello',
            location: {
              uri: 'file://' + directory + '/src/index.js',
              range: { start: { line: 0 } },
            },
          },
        ])
      case '/vcs':
        return send({ branch: 'main' })
      case '/file/status':
      case '/vcs/diff':
        return send(diff)
      case '/session/status':
        return send(db.status)
      case '/experimental/session':
      case '/session':
        return send(
          method === 'POST'
            ? session(directory, body).info
            : [...db.sessions.values()].map((s) => s.info),
        )
      case '/pty': {
        if (method === 'GET') return send([...db.ptys.values()])
        const pty = {
          id: id('pty'),
          title: 'Test',
          cwd: directory,
          status: 'running',
        }
        db.ptys.set(pty.id, pty)
        return send(pty)
      }
    }
    if (resource === 'pty') {
      if (action === 'connect-token') return send({ ticket: 'test-ticket', expires_in: 60 })
      if (method === 'DELETE') return send(db.ptys.delete(key))
      return send(db.ptys.get(key) || {})
    }
    if (resource === 'permission' || resource === 'question') {
      const ask = db[resource].find((q) => q.id === key)
      if (!ask) return send({}, 404)
      db[resource] = db[resource].filter((q) => q !== ask)
      emit(directory, resource + (action === 'reject' ? '.rejected' : '.replied'), {
        requestID: key,
        sessionID: ask.sessionID,
        ...body,
      })
      finish(
        db.sessions.get(ask.sessionID),
        body.reply || body.answers?.flat().join(',') || 'reject',
      )
      return send(true)
    }
    const s = db.sessions.get(key)
    if (resource !== 'session' || !s) return send({}, 404)
    switch (action) {
      case 'shell':
      case 'init':
        return send(body)
      case 'message': {
        const [, , , , messageID, , partID] = path.split('/')
        if (messageID) {
          const row = s.history.find((r) => r.info.id === messageID)
          if (!row) return send({}, 404)
          if (!partID && method === 'GET') return send(row)
          if (partID && method === 'PATCH')
            row.parts = row.parts.map((p) => (p.id === partID ? body : p))
          if (partID && method === 'DELETE') row.parts = row.parts.filter((p) => p.id !== partID)
          if (!partID && method === 'DELETE') s.history = s.history.filter((r) => r !== row)
          return send(true)
        }
        if (s.fork) await s.fork.history.promise
        if (
          query.has('limit') &&
          key === 'ses_demo' &&
          s.history.length === 2 &&
          (!pauseHistory || pauseHistory())
        ) {
          if (query.has('before')) {
            if (pauseHistory) await pauseHistory()
            return send(s.history.slice(0, -1))
          }
          res.setHeader('x-next-cursor', 'previous')
          return send(s.history.slice(-1))
        }
        const n = Number(query.get('limit'))
        if (n > 0 && (n < s.history.length || query.has('before'))) {
          const end = Number(query.get('before')) || s.history.length
          const offset = Math.max(0, end - n)
          if (offset) res.setHeader('x-next-cursor', String(offset))
          return send(s.history.slice(offset, end))
        }
        return send(s.history)
      }
      case 'children':
        return send(
          [...db.sessions.values()].filter((c) => c.info.parentID === key).map((c) => c.info),
        )
      case 'todo':
        return send(s.todos ?? [{ content: '确认变更', priority: 'high', status: 'pending' }])
      case 'diff':
        return send(diff)
      case 'command':
      case 'prompt_async':
        // A real /command can hold its response while the agent is working.
        // Only the next prompt releases this one, so the UI cannot rely on HTTP completion.
        if (s.releaseCommand) {
          s.releaseCommand()
          delete s.releaseCommand
        }
        if (body.parts?.[0]?.text === '直接纠正') {
          // The previous run's idle can trail the new 204. Leave more than
          // one queue interval before the new run publishes its busy event.
          send(undefined, 204)
          state(s, 'idle')
          const timer = setTimeout(() => {
            timers.delete(timer)
            prompt(db, s, body)
          }, 430)
          timers.add(timer)
          return
        }
        prompt(db, s, body)
        if (action === 'command' && body.command === 'review' && body.arguments === '等待追加') {
          const current = s.history.at(-1)
          s.releaseCommand = () => send(current)
          return
        }
        return action === 'command' ? send(s.history.at(-1)) : send(undefined, 204)
      case 'fork': {
        const gate = nextFork
        nextFork = undefined
        const copy = session(directory, { title: gate?.title || '分支会话' })
        if (gate) {
          const sessionID = copy.info.id
          copy.fork = gate
          const ids = new Map()
          for (const row of s.history) {
            if (row.info.id === body.messageID) break
            const { info, parts } = structuredClone(row)
            info.id = id('msg')
            ids.set(row.info.id, info.id)
            info.sessionID = sessionID
            if (info.parentID) info.parentID = ids.get(info.parentID)
            for (const part of parts)
              Object.assign(part, { id: id('prt'), messageID: info.id, sessionID })
            copy.history.push({ info, parts })
          }
          const publish = ({ info, parts }) => {
            emit(directory, 'message.updated', { sessionID, info })
            for (const part of parts)
              emit(directory, 'message.part.updated', { sessionID, part, time: Date.now() })
          }
          // Fork writes, its HTTP response and delivery on the event stream are independent.
          copy.history.slice(0, -1).forEach(publish)
          gate.sessionID = sessionID
          gate.messages = [...ids.values()]
          const last = copy.history.at(-1)
          gate.last = () => publish(last)
          await gate.post.promise
          return send(copy.info)
        }
        for (const row of s.history) {
          if (row.info.id === body.messageID) break
          add(copy, row.info.role, row.parts[0].text)
        }
        return send(copy.info)
      }
      case 'abort':
        clearInterval(s.timer)
        timers.delete(s.timer)
        emit(s.info.directory, 'session.error', {
          sessionID: s.info.id,
          error: { name: 'MessageAbortedError', data: { message: 'Aborted' } },
        })
        state(s, 'idle')
        return send(true)
      case 'summarize':
        return send(true)
      case 'revert':
        s.info.revert = body
        break
      case 'unrevert':
        delete s.info.revert
        break
      default:
        if (method === 'GET') return send(s.info)
        if (method === 'DELETE') {
          db.sessions.delete(key)
          emit(directory, 'session.deleted', { sessionID: key, info: s.info })
          return send(true)
        }
        if (body.title) s.info.title = body.title
        if (body.time) s.info.time.archived = body.time.archived
    }
    s.info.time.updated = Date.now()
    emit(directory, 'session.updated', { sessionID: key, info: s.info })
    send(s.info)
  })
  server.on('upgrade', (req, socket) => {
    // A fixed banner exercises the terminal transport without any real PTY.
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
        accept +
        '\r\n\r\n',
    )
    const banner = Buffer.from('Fixture terminal\r\n$ ')
    socket.write(Buffer.concat([Buffer.from([0x81, banner.length]), banner]))
    socket.resume()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    requests,
    pauseNextFork(title) {
      nextFork = { title, post: Promise.withResolvers(), history: Promise.withResolvers() }
      return nextFork
    },
    addProvider(directory, provider) {
      providers.providers.push(provider)
      emit(directory, 'server.instance.disposed', {})
    },
    addSession(directory, params, updated) {
      return session(directory, params, false, updated).info.id
    },
    // Drive streaming boundaries from the test, without relying on a timed
    // gap between a tool update, the next assistant step and session.idle.
    assistantStep(directory, sessionID, { start, parts, finish, error, status }) {
      const s = projects.get(directory).sessions.get(sessionID)
      if (start) add(s, 'assistant', '')
      const row = s.history.at(-1)
      const { info } = row
      for (const [index, value] of (parts || []).entries()) {
        const part = {
          id: row.parts[index]?.id || id('prt'),
          messageID: info.id,
          sessionID,
          ...value,
        }
        row.parts[index] = part
        emit(directory, 'message.part.updated', { sessionID, part, time: Date.now() })
      }
      if (finish || error) {
        Object.assign(info, { finish, error })
        info.time.completed = Date.now()
        emit(directory, 'message.updated', { sessionID, info })
      }
      if (status) state(s, status)
    },
    askCommand(directory, sessionID, command) {
      const db = projects.get(directory)
      const ask = {
        id: id('per'),
        sessionID,
        permission: 'bash',
        patterns: [command],
        always: [],
        metadata: { command, workdir: directory },
      }
      state(db.sessions.get(sessionID), 'busy')
      db.permission.push(ask)
      emit(directory, 'permission.asked', ask)
      return ask.id
    },
    longHistory(length) {
      const s = session(home, { title: '长记录' })
      const sessionID = s.info.id
      s.history = Array.from({ length }, (_, i) => {
        const messageID = id('msg')
        return {
          info: {
            id: messageID,
            sessionID,
            role: i % 2 ? 'assistant' : 'user',
            time: { created: i + 1, completed: i + 2 },
          },
          parts: [
            {
              id: id('prt'),
              messageID,
              sessionID,
              type: 'text',
              text: '第 ' + (i + 1) + ' 条消息',
            },
          ],
        }
      })
      return sessionID
    },
    setTodos(directory, sessionID, todos, status) {
      const s = projects.get(directory).sessions.get(sessionID)
      s.todos = todos
      if (status) state(s, status)
      emit(directory, 'todo.updated', { sessionID, todos })
    },
    pluginFile({ action, directory, id, expected, source }) {
      const files = projects.get(directory).plugins
      const old = files.get(id)
      if (action !== 'check' && expected !== (old?.hash ?? null)) throw Error('远端文件已更改')
      if (action === 'remove') files.delete(id)
      if (action === 'install')
        files.set(id, {
          hash: createHash('sha256').update(source).digest('hex'),
          header: source.split('\n', 1)[0],
        })
      return { hash: null, header: null, writable: true, ...files.get(id) }
    },
    close() {
      for (const timer of timers) clearInterval(timer)
      for (const socket of sockets) socket.destroy()
      server.close()
      server.closeAllConnections()
    },
  }
}
module.exports = { startFixture }
