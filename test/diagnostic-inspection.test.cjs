'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { inspectionScript, parseInspection } = require('../desktop/diagnostic-inspection.cjs')

const python = { skip: process.platform === 'win32' || !!spawnSync('python3', ['-V']).error }
const wrap = (data) => 'OPENCODE_LOCAL_INSPECTION ' + JSON.stringify(data)

test('inspection embeds only bounded integer inputs', () => {
  for (const port of [0, 65536, NaN, false, null, '4096', '22\nprint(1)'])
    assert.throws(() => inspectionScript(port, 30), /端口/)
  for (const timeout of [0, -1, 0.1, 121, Infinity, '30', undefined])
    assert.throws(() => inspectionScript(4096, timeout), /等待时间/)
})

test('only allowlisted inspection facts cross the transport boundary', () => {
  const row = {
    pid: 25,
    port: 1234,
    owner: 'current',
    runtime: 'native',
    mode: 'serve',
    loopback: true,
    auth: false,
  }
  const health = {
    port: 1234,
    status: 200,
    durationMs: 11,
    healthy: true,
    version: '1.18.4',
    error: null,
    scheme: null,
  }
  const valid = { partial: false, services: [row], health }
  const noisy = wrap({
    ...valid,
    banner: 'PRIVATE',
    services: [{ ...row, cmdline: 'PRIVATE', environ: 'PRIVATE' }],
    health: { ...health, headers: 'PRIVATE', body: 'PRIVATE' },
  })
  assert.deepEqual(parseInspection('PRIVATE\r\n' + noisy + '\nPRIVATE\n'), valid)
  for (const input of [
    'PRIVATE',
    null,
    noisy + '\n' + noisy,
    noisy + '\n' + 'x'.repeat(16384),
    'OPENCODE_LOCAL_INSPECTION {PRIVATE',
    wrap({ ...valid, services: Array(33).fill(row) }),
    ...[
      { pid: 0 },
      { pid: null },
      { mode: 'PRIVATE' },
      { owner: 'other' },
      { auth: 'PRIVATE' },
      { port: 65536 },
      { loopback: 0 },
    ].map((patch) => wrap({ ...valid, services: [{ ...row, ...patch }] })),
    ...[
      { scheme: 'Basic PRIVATE' },
      { version: '1.2.3-PRIVATE' },
      { error: 'PRIVATE' },
      { durationMs: -1 },
      { status: 403 },
    ].map((patch) => wrap({ ...valid, health: { ...health, ...patch } })),
  ])
    assert.throws(
      () => parseInspection(input),
      (e) => /检查结果无效/.test(e.message) && !/PRIVATE/.test(e.message),
    )
})

// Use a synthetic process table. Every socket and HTTP operation is intercepted.
function inspect(
  t,
  { setup = '', port, conflictPort, status = 200, header = '', body = '', failure = '' } = {},
) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'align-inspection-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const script = inspectionScript(port, 15, conflictPort).replace('proc = "/proc"', 'proc = "."')
  assert.ok(!script.includes('/proc'))
  const input = String.raw`import http.client, json, os, socket, sys
from pathlib import Path

uid = os.geteuid()
private = set()
Path("net").mkdir()
for table in ("tcp", "tcp6"):
    Path("net/" + table).write_text("  sl  local_address rem_address st\n")

def listen(port, inode, owner=uid, address="0100007F"):
    name = "net/tcp" if len(address) == 8 else "net/tcp6"
    with open(name, "a") as f:
        f.write("  0: %s:%04X 00000000:0000 0A 0:0 0:0 0 %d 0 %d\n" % (address, port, owner, inode))

def process(pid, exe, args, sockets=(), owner=uid, env=b"PRIVATE=PRIVATE\0"):
    folder = Path(str(pid))
    (folder / "fd").mkdir(parents=True)
    (folder / "status").write_text("Uid:" + ("\t" + str(owner)) * 4 + "\n")
    (folder / "exe").symlink_to("/PRIVATE/" + exe)
    (folder / "cmdline").write_bytes(b"\0".join((args + " PRIVATE").encode().split()) + b"\0")
    (folder / "environ").write_bytes(env)
    if owner != uid:
        private.add(folder.stat().st_ino)
    for i, inode in enumerate(sockets):
        (folder / "fd" / str(i)).symlink_to("socket:[%d]" % inode)

${setup}
real_open = os.open
def guarded_open(path, *args, **kwargs):
    if path in ("environ", "cmdline"):
        assert os.fstat(kwargs["dir_fd"]).st_ino not in private
    return real_open(path, *args, **kwargs)
os.open = guarded_open
def reject(*args, **kwargs):
    raise AssertionError("unexpected side effect")
socket.socket = os.kill = reject
calls = 0
class HTTP:
    status = ${status}
    def __init__(self, address, port, timeout):
        assert address == "127.0.0.1" and port == ${port ?? 'None'} and timeout == 15
    def request(self, method, path, headers):
        global calls
        calls += 1
        assert method == "GET" and path == "/global/health" and headers == {"Connection": "close"}
        ${failure || 'pass'}
    def getresponse(self): return self
    def getheader(self, key, default):
        assert key == "WWW-Authenticate"
        return ${JSON.stringify(header)}
    def read(self, limit):
        assert limit <= 16385 and self.status == 200
        return ${JSON.stringify(body)}.encode()[:limit]
    def close(self): pass
http.client.HTTPConnection = HTTP
${script}
assert calls == ${port ? 1 : 0}
`
  const result = spawnSync('python3', ['-I', '-'], { cwd, input, encoding: 'utf8', timeout: 5000 })
  assert.ifError(result.error)
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0)
  assert.doesNotMatch(result.stdout, /PRIVATE|OPENCODE_SERVER_|127\.0\.0\.1/)
  return parseInspection(result.stdout, conflictPort)
}

test('reports both listeners of a rejected port without sending HTTP to either', python, (t) => {
  const { services, health } = inspect(t, {
    conflictPort: 4096,
    setup: `
listen(4096, 10)
listen(4096, 11, address="00000000000000000000000001000000")
listen(8080, 12)
process(35, "node", "node other.js", [10, 11, 12])`,
  })
  assert.equal(health, null)
  assert.deepEqual(
    services.map((s) => s.port),
    [4096, 4096],
  )
  assert.ok(services.every((s) => s.pid === null && s.mode === 'unknown'))
})

test(
  'native, Node and Bun inventory is read-only, account scoped and never probes discovered ports',
  python,
  (t) => {
    const { services, health, partial } = inspect(t, {
      setup: String.raw`
listen(4100, 10)
listen(4200, 20, address="00000000")
listen(4300, 30, address="00000000000000000000000001000000")
listen(4400, 40, uid+1)
listen(4500, 50)
process(1, "opencode-linux-x64", "opencode serve", [10, 10], env=b"OTHER=PRIVATE\0OPENCODE_SERVER_PASSWORD=PRIVATE\0")
process(2, "node", "node /PRIVATE/opencode web", [20], env=b"OPENCODE_SERVER_PASSWORD=\0")
process(3, "bun", "bun run /PRIVATE/opencode serve", [30])
process(4, "opencode", "opencode serve", [40], uid+1)
process(5, "node", "node other.js opencode serve", [50])
process(6, ".opencode (deleted)", "opencode run")
process(7, "node", "node /PRIVATE/opencode serve", [], uid+1)
`,
    })
    assert.equal(health, null)
    assert.equal(partial, false)
    assert.deepEqual(
      services.sort((a, b) => a.pid - b.pid),
      [
        {
          pid: 1,
          owner: 'current',
          runtime: 'native',
          mode: 'serve',
          port: 4100,
          loopback: true,
          auth: true,
        },
        {
          pid: 2,
          owner: 'current',
          runtime: 'node',
          mode: 'web',
          port: 4200,
          loopback: false,
          auth: false,
        },
        {
          pid: 3,
          owner: 'current',
          runtime: 'bun',
          mode: 'serve',
          port: 4300,
          loopback: true,
          auth: false,
        },
        {
          pid: 4,
          owner: 'other',
          runtime: 'native',
          mode: 'unknown',
          port: 4400,
          loopback: true,
          auth: null,
        },
        {
          pid: 6,
          owner: 'current',
          runtime: 'native',
          mode: 'other',
          port: null,
          loopback: null,
          auth: false,
        },
      ],
    )
  },
)

test(
  'checks one selected port without credentials, redirects, headers, or private version suffixes',
  python,
  (t) => {
    const port = 9911
    const result = inspect(t, {
      port,
      setup: 'listen(9911, 99, uid+1)\nlisten(9999, 100)',
      body: '{"healthy":true,"version":"v1.22.3-PRIVATE","extra":"PRIVATE"}',
    })
    assert.deepEqual(result.services, [
      {
        pid: null,
        owner: 'other',
        runtime: 'unknown',
        mode: 'unknown',
        port,
        loopback: true,
        auth: null,
      },
    ])
    assert.equal(result.health.version, '1.22.3')
    assert.equal(result.health.healthy, true)
    assert.equal(result.health.error, null)
    for (const [status, header, scheme] of [
      [401, 'bAsIc realm="PRIVATE"', 'Basic'],
      [403, 'PRIVATE', 'Other'],
      [302, '', null],
    ]) {
      const { health } = inspect(t, { port, status, header })
      assert.equal(health.status, status)
      assert.equal(health.scheme, scheme)
      assert.equal(health.healthy, null)
    }
    for (const [failure, error] of [
      ['raise Deadline()', 'timeout'],
      ['raise ConnectionRefusedError("PRIVATE")', 'refused'],
      ['raise ConnectionResetError("PRIVATE")', 'reset'],
      ['raise OSError("PRIVATE")', 'network'],
    ])
      assert.equal(inspect(t, { port, failure }).health.error, error)
    assert.equal(inspect(t, { port, body: 'PRIVATE'.repeat(3000) }).health.error, 'protocol')
  },
)

test('large and partial tables stay bounded and preserve the selected listener', python, (t) => {
  const snapshot = inspect(t, {
    port: 9988,
    status: 503,
    setup: 'for pid in range(1, 70): process(pid, "opencode", "opencode run")\nlisten(9988, 77)',
  })
  assert.equal(snapshot.partial, true)
  assert.equal(snapshot.services.length, 32)
  assert.ok(snapshot.services.some((item) => item.port === 9988))
  const unreadable = inspect(t, {
    setup:
      'process(1,"opencode","opencode serve")\nPath("1/environ").unlink()\nPath("net/tcp").unlink()',
  })
  assert.equal(unreadable.partial, true)
  assert.equal(unreadable.services[0].auth, null)
})
