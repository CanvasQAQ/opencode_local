'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildReport } = require('../desktop/diagnostic-report.cjs')

const startedAt = Date.UTC(2026, 11, 29, 8)
const input = {
  startedAt,
  appVersion: '1.0.0',
  platform: 'darwin',
  timeout: 30,
  userSet: true,
  autoPort: true,
  prefixSet: false,
  startService: true,
  previousPort: 4097,
  previousUserChanged: true,
  finished: true,
}
const trace = [
  { stage: 'config', state: 'ok', port: 22, userMatches: true, proxy: false },
  {
    stage: 'compare',
    state: 'ok',
    sameUser: false,
    sameHost: true,
    sameIdentity: false,
    samePort: true,
    sameProxy: true,
    port: 22,
  },
  {
    stage: 'login',
    state: 'ok',
    userMatches: true,
    auth: false,
    usernameSet: true,
    opencode: true,
    python: true,
  },
  { stage: 'discovery', state: 'ok', port: 4096, source: 'managed' },
  { stage: 'tunnel', state: 'ok', localPort: 55000, port: 4096 },
]
const auth = {
  stage: 'health',
  state: 'error',
  port: 4096,
  attempt: 1,
  reason: 'HEALTH_AUTH',
  status: 401,
  scheme: 'Basic',
}
const remote = {
  stage: 'inspect',
  state: 'warning',
  partial: false,
  services: [
    {
      pid: 314,
      port: 4096,
      owner: 'current',
      runtime: 'native',
      mode: 'serve',
      auth: true,
      loopback: true,
    },
  ],
  health: { port: 4096, status: 401, scheme: 'Basic', durationMs: 3 },
}
const ok = {
  stage: 'health',
  state: 'ok',
  port: 4096,
  status: 200,
  healthy: true,
  version: 'v1.21.3+private',
}

test('separates SSH account changes from HTTP 401 and preserves evidence from both checks', () => {
  const steps = [
    ...trace,
    auth,
    { stage: 'events', state: 'skipped' },
    remote,
    { stage: 'cleanup', state: 'ok' },
  ].map((event, index) => ({ ...event, offsetMs: index * 8, durationMs: 7 }))
  const { text, result, summary, steps: rows } = buildReport({ ...input, steps })
  assert.equal(result, 'error')
  assert.match(summary, /SSH 已连通.*隧道和远端直查均返回 HTTP 401.*Basic/)
  assert.match(summary, /SSH 用户名不会用作 HTTP 凭据/)
  assert.match(rows[1].description, /账号.*不同.*仅对比本机/)
  assert.match(rows[2].description, /登录环境未检测到服务密码变量/)
  assert.match(rows[5].description, /GET \/global\/health.*HTTP 401.*Basic/)
  assert.match(rows[7].description, /远端直查.*HTTP 401.*3 ms/)
  assert.match(rows[7].description, /端口 4096.*PID 314.*当前 SSH 账号.*已设服务密码变量/)
  assert.deepEqual(
    rows.map((row) => row.stage),
    steps.map((step) => step.stage),
  )
  assert.match(text, /durationMs=71 .*startedAt=2026-12-29T08:00:00.000Z/)
  assert.match(text, /previousPort=4097 previousUserChanged=true/)
  assert.match(text, /sameUser=false sameHost=true samePort=true sameIdentity=false/)
  assert.match(text, /stage=health state=error offsetMs=40 durationMs=7.*status=401 scheme=Basic/)
  assert.match(text, /pid=314 port=4096 owner=current.*auth=true/)
  assert.match(text, /未启动或停止服务/)
})

test('does not conflate different ports, unknown ownership, process authentication or a prior SSH login', () => {
  const inspect = {
    ...remote,
    health: { ...remote.health, port: 4097 },
    services: [{ port: 4096, owner: 'other', auth: true }],
  }
  const result = buildReport({ ...input, steps: [...trace, auth, inspect] })
  assert.doesNotMatch(result.summary, /均返回/)
  assert.match(result.summary, /其他账号/)
  assert.doesNotMatch(result.text, /owner=other.*auth=true/)
  const changed = buildReport({
    ...input,
    steps: [auth, { ...remote, health: { port: 4096, status: 200 } }],
  })
  assert.match(changed.summary, /直查返回 HTTP 200/)
  const same = buildReport({
    ...input,
    previousPort: 4096,
    steps: [
      { stage: 'compare', state: 'ok', sameUser: true },
      { ...auth, scheme: null },
    ],
  })
  assert.match(same.summary, /账号相同/)
  assert.doesNotMatch(same.text, /Basic|Bearer|Digest/)
  const rejected = buildReport({
    ...input,
    steps: [{ stage: 'login', state: 'error', reason: 'SSH_AUTH', exitCode: 255 }],
  })
  assert.match(rejected.summary, /SSH 认证失败/)
  assert.match(rejected.text, /exitCode=255/)
  assert.doesNotMatch(rejected.summary, /HTTP 401/)
})

test('retains repeated health attempts, supported versions and nonfatal event fallback', () => {
  const retry = {
    stage: 'health',
    state: 'warning',
    reason: 'HEALTH_TIMEOUT',
    attempt: 1,
    durationMs: 30000,
  }
  const checked = { ...ok, attempt: 2, durationMs: 126 }
  const report = buildReport({ ...input, steps: [retry, checked] })
  assert.equal(report.result, 'warning')
  assert.match(report.summary, /后续查询已通过/)
  assert.match(report.text, /attempt=1[\s\S]*version=1\.21\.3.*attempt=2/)
  assert.doesNotMatch(report.text, /private/)
  const events = buildReport({
    ...input,
    steps: [ok, { stage: 'events', state: 'warning', status: 404, reason: 'EVENTS_UNSUPPORTED' }],
  })
  assert.match(events.summary, /按项目订阅/)
  assert.match(events.text, /GET \/global\/event/)
  assert.equal(buildReport({ ...input, steps: [ok] }).result, 'ok')
  assert.equal(buildReport({ ...input, finished: false, steps: [auth] }).result, 'running')
  assert.equal(buildReport({ ...input, cancelled: true, steps: [auth] }).result, 'cancelled')
})

test('never emits external text, credentials, process arguments, profile identifiers or invalid facts', () => {
  const privateData = {
    id: 'private-id',
    user: 'private-account',
    host: '192.168.1.5',
    prefix: '/private/path',
    raw: 'private token',
    message: 'private',
    hint: 'private',
    detail: 'private',
    name: 'private',
    headers: { authorization: 'private' },
    argv: ['private'],
    password: 'private',
    cmdline: 'private',
    request: 'GET /session/private',
    reason: 'PRIVATE_ERROR',
    body: 'private',
    title: 'private',
  }
  const report = buildReport({
    ...input,
    ...privateData,
    platform: 'private',
    appVersion: '1.0.1-private',
    sshPort: '22',
    port: 65536,
    startedAt: 'private',
    timeout: 'private',
    steps: [
      { ...privateData, stage: 'login', state: 'ok', userMatches: 'private', auth: 1 },
      {
        ...privateData,
        stage: 'health',
        state: 'error',
        scheme: 'Basic realm="private"',
        version: '192.168.1.5',
        exitCode: 256,
        status: '401',
      },
      {
        ...privateData,
        stage: 'inspect',
        state: 'warning',
        services: [
          {
            ...privateData,
            port: 4096,
            pid: 'private',
            runtime: 'private',
            mode: 'private',
            owner: 'private',
            auth: true,
          },
        ],
        health: {
          ...privateData,
          port: 4096,
          version: '1.2.3+private',
          scheme: 'private',
          error: 'private',
        },
      },
      { stage: '__proto__', state: 'ok' },
      { stage: 'private', state: 'error' },
      { stage: 'health', state: 'private' },
    ],
  })
  assert.equal(report.steps.length, 3)
  assert.doesNotMatch(
    JSON.stringify(report),
    /private|192\.168\.1\.5|65536|realm|__proto__|auth=true/i,
  )
  assert.match(report.text, /appVersion=1\.0\.1/)
  assert.match(report.text, /version=1\.2\.3/)
})

test('clipboard includes at most 16 prior events without affecting current steps or result', () => {
  const recent = Array.from({ length: 20 }, (_, index) => ({
    at: startedAt - 100 + index,
    stage: 'launch',
    durationMs: 1000 + index,
    reason: 'LAUNCH_EXIT',
    exitCode: 127,
    port: 4096,
    sshPort: 22,
    message: 'private',
    detail: 'private',
    id: 'private',
    request: 'GET /session/private',
  }))
  recent[19] = {
    ...recent[19],
    stage: 'request',
    request: 'GET /session/:id/message',
    reason: 'HTTP_500',
  }
  recent[18] = {
    ...recent[18],
    stage: 'stop',
    reason: 'STOP_PRIVATE',
    scheme: 'Basic realm="private"',
  }
  recent[17] = {
    ...recent[17],
    stage: 'health',
    reason: 'HEALTH_AUTH',
    status: 401,
    scheme: 'Basic',
  }
  const report = buildReport({ ...input, steps: [ok], recent })
  const before = buildReport({ ...input, steps: [ok] })
  assert.equal(report.summary, before.summary)
  assert.equal(report.result, before.result)
  assert.deepEqual(report.steps, before.steps)
  assert.equal(report.text.match(/^at=/gm).length, 16)
  assert.doesNotMatch(report.text, /private|durationMs=1003/i)
  assert.match(report.text, /stage=launch reason=LAUNCH_EXIT.*exitCode=127 durationMs=1004/)
  assert.match(report.text, /HTTP_500.*GET \/session\/:id\/message/)
  assert.match(report.text, /stage=health reason=HEALTH_AUTH.*status=401 scheme=Basic/)
})

test('a failed discovery stays actionable even if inspection succeeds', () => {
  const { result, summary, steps } = buildReport({
    ...input,
    steps: [
      { stage: 'discovery', state: 'error', reason: 'DISCOVERY_MULTIPLE_OWNERS' },
      { stage: 'tunnel', state: 'skipped' },
      { stage: 'health', state: 'skipped' },
      {
        stage: 'inspect',
        state: 'ok',
        services: [{ pid: 734, owner: 'current', runtime: 'native' }],
      },
    ],
  })
  assert.equal(result, 'error')
  assert.match(summary, /多个进程共用同一端口/)
  assert.match(steps[2].description, /未发送状态查询/)
  assert.match(steps[3].description, /未确认监听端口.*PID 734/)
})

test('HTTP 500 preserves a classified cause without accepting arbitrary response text', () => {
  const check = (cause) =>
    buildReport({ ...input, steps: [{ stage: 'health', state: 'error', status: 500, cause }] })
  assert.match(check('ENOSPC').text, /cause=ENOSPC.*存储空间不足/)
  assert.doesNotMatch(check('ENOSPC private data').text, /private/)
  assert.doesNotMatch(check('__proto__').text, /__proto__/)
})
