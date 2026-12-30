'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const {
  discoverScript,
  stopScript,
  stopResult,
  inspectionFailure,
} = require('../desktop/serve-process.cjs')

const python = { skip: process.platform === 'win32' || !!spawnSync('python3', ['-V']).error }

// Only use a synthetic proc tree. Replace both ways of sending a signal and
// advance a fake clock instead of waiting for TERM and KILL timeouts.
function run(t, setup = '', onSignal = 'gone()', port = 4096, source = stopScript(port)) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-process-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const script = source.replace('proc = "/proc"', 'proc = "."')
  assert.ok(!script.includes('"/proc"'))
  const input = String.raw`import os, time, signal
from pathlib import Path

def tcp_row(port=${port}, inode=20, addr="0100007F", uid=os.getuid()):
    return "  0: %s:%04X 00000000:0000 0A 0:0 0:0 0 %d 0 %d\n" % (addr, port, uid, inode)

def listen(rows):
    Path("net/tcp").write_text("  sl  local_address rem_address st\n" + rows)

def process(args="opencode serve --port ${port}", exe="opencode", pid=44, inode=20, start=70):
    folder = Path(str(pid))
    (folder / "fd").mkdir(parents=True, exist_ok=True)
    (folder / "cmdline").write_bytes(b"\0".join(args.encode().split()) + b"\0")
    (folder / "status").write_text("Uid:" + ("\t" + str(os.getuid())) * 4 + "\n")
    (folder / "stat").write_text(str(pid) + " (a ) b) S " + "0 " * 18 + str(start))
    for target, source in [("exe", "/bin/" + exe), ("fd/3", "socket:[%d]" % inode)]:
        item = folder / target
        if item.is_symlink(): item.unlink()
        item.symlink_to(source)

def gone():
    Path("44/stat").unlink()
    listen("")

now = 0
def advance(seconds):
    global now
    now = round(now + seconds, 2)

def send(pid, sig):
    assert pid == 44
    print("TERM" if sig == signal.SIGTERM else "KILL", round(now, 1))
    ${onSignal}

time.monotonic = lambda: now
time.sleep = advance
os.kill = send
os.pidfd_open = lambda pid: pid + 100
signal.pidfd_send_signal = lambda fd, sig: send(fd - 100, sig)
Path("net").mkdir()
listen(tcp_row())
process()
${setup}
${script}`
  const result = spawnSync('python3', ['-I', '-'], { cwd, input, encoding: 'utf8', timeout: 5000 })
  assert.ifError(result.error)
  assert.equal(result.stderr, '')
  return [result.status, result.stdout.trim()]
}

test('service control only embeds a valid integer port and explains stop failures', () => {
  for (const port of [0, 65536, NaN, 3.5, '4096', '1\nx'])
    assert.throws(() => stopScript(port), /端口/)
  for (const code of [0, 10]) assert.doesNotThrow(() => stopResult(code))
  for (const code of [14, 127]) assert.throws(() => stopResult(code), /python3/)
  assert.throws(() => stopResult(11), /无法确认/)
  assert.throws(() => stopResult(12), /权限/)
  assert.throws(() => stopResult(13), /超时/)
  assert.throws(() => stopResult(15), /变化/)
  assert.throws(() => stopResult(null), /无法确认/)
})

test('inspection explanations use only known failure markers and checked ports', () => {
  const mismatch = 'OPENCODE_LOCAL_CHECK PORT_MISMATCH 4096 NONE 4100'
  const stop = inspectionFailure('stop', 11, mismatch, 4096)
  assert.equal(stop.reason, 'STOP_PORT_MISMATCH')
  assert.equal(stop.stopUnsent, true)
  assert.match(stop.message, /4096.*4100.*未发送停止请求/)
  assert.match(stop.hint, /核对/)
  assert.match(stop.detail, /启动/)
  const discovery = inspectionFailure('discovery', 11, mismatch, 12345)
  assert.equal(discovery.reason, 'DISCOVERY_PORT_MISMATCH')
  assert.equal(discovery.stopUnsent, undefined)
  assert.equal(discovery.port, 4096)
  assert.match(discovery.hint, /高级设置/)
  assert.doesNotMatch(discovery.message, /停止|12345/)
  assert.match(
    inspectionFailure('stop', 11, mismatch.replace('4100', '0'), 4096).message,
    /自动分配/,
  )
  for (const code of [0, 10, 13, 16, 18, 101, 255, null])
    assert.equal(inspectionFailure('stop', code, mismatch, 4096), undefined)
  const fallback = inspectionFailure('stop', 11, undefined, 4096)
  assert.equal(fallback.stopUnsent, undefined)
  assert.doesNotMatch(fallback.message, /停止|退出码/)
  for (const line of [
    mismatch + ' PRIVATE',
    mismatch.replace('4100', '4096'),
    mismatch.replace('4100', '65536'),
    mismatch.replace('4096', '4000'),
    'OPENCODE_LOCAL_CHECK PRIVATE 4096 TERM',
    'OPENCODE_LOCAL_CHECK MANAGED_MISMATCH 4096 NONE',
    'OPENCODE_LOCAL_CHECK PORT_BUSY 4096 NONE',
    'OPENCODE_LOCAL_CHECK OTHER_USER 4096 NONE',
    'OPENCODE_LOCAL_CHECK NOT_OPENCODE 4096 PRIVATE',
    'OPENCODE_LOCAL_CHECK NOT_OPENCODE 4096 NONE 4100',
  ])
    assert.deepEqual(inspectionFailure('stop', 11, line, 4096), fallback)
  assert.deepEqual(
    inspectionFailure('discovery', 11, mismatch.replace('NONE', 'TERM')),
    inspectionFailure('discovery', 11),
  )
})

test(
  'stop identifies one listener by socket and command, including detached npm installs',
  python,
  (t) => {
    for (const setup of [
      'process("opencode serve")',
      'process("/bin/opencode serve --hostname 127.0.0.1 --port=4096 --no-mdns")',
      'process("node /opt/opencode-ai/bin/opencode serve --port 4096", "node")',
      'process("node /opt/opencode-ai/bin/opencode serve --port=4096", "nodejs")',
      'process("/opt/.opencode serve --port 4096", ".opencode (deleted)")',
      'process(pid=45, inode=2)\nPath("44/fd/4").symlink_to("socket:[20]")',
    ])
      assert.deepEqual(run(t, setup), [0, 'TERM 0'])
    assert.deepEqual(run(t, '', 'gone()', 12345), [0, 'TERM 0'])
    assert.deepEqual(run(t, 'listen(tcp_row(port=5000))'), [10, ''])
  },
)

test('no signal to unknown, ambiguous or differently owned listeners', python, (t) => {
  for (const [setup, kind, code = 11, extra = ''] of [
    ['process("opencode run serve --port 4096")', 'NOT_OPENCODE'],
    ['process("opencode serve --port 14096")', 'PORT_MISMATCH', 11, ' 14096'],
    ['process("opencode serve --port 0")', 'PORT_MISMATCH', 11, ' 0'],
    ['process("opencode serve --port=4096 --port 4096")', 'PORT_ARGUMENT'],
    ['process("other-opencode serve --port 4096")', 'NOT_OPENCODE'],
    ['process("other opencode serve --port 4096", "other")', 'NOT_OPENCODE'],
    ['process("opencode serve", "unrelated")', 'NOT_OPENCODE'],
    ['process("node /opt/other.js opencode serve --port=4096", "node")', 'NOT_OPENCODE'],
    ['process(pid=45)', 'MULTIPLE_OWNERS'],
    ['process(inode=22)', 'NO_OWNER'],
    ['listen(tcp_row(inode=0))', 'SOCKET'],
    ['listen(tcp_row() + tcp_row(inode=21))', 'MULTIPLE_LISTENERS'],
    ['listen(tcp_row(addr="00000000"))', 'ADDRESS'],
    ['listen(tcp_row(addr="0200007F"))', 'ADDRESS'],
    [
      'Path("net/tcp6").write_text("local_address\\n" + tcp_row(addr="0"*32))',
      'MULTIPLE_LISTENERS',
    ],
    ['listen(tcp_row(uid=os.getuid()+1))', 'OTHER_USER', 12],
    ['Path("44/status").write_text("Uid: -1 -1 -1 -1")', 'UNVERIFIED_USER', 12],
    ['Path("net/tcp").unlink()', 'PROC', 14],
    ['Path("44/stat").unlink()', 'START_TIME'],
    ['Path("44/fd/3").unlink()\nprocess(pid=1)', 'SYSTEM_PROCESS'],
    ['listen("bad row\\n")', 'CHECK_FAILED'],
  ]) {
    const output = run(t, setup)
    assert.deepEqual(output, [code, 'OPENCODE_LOCAL_CHECK ' + kind + ' 4096 NONE' + extra], setup)
    const explanation = inspectionFailure('stop', code, output[1], 4096)
    assert.equal(explanation.reason, 'STOP_' + kind)
    assert.equal(explanation.stopUnsent, true)
    assert.match(explanation.message, /4096.*未发送停止请求/)
  }
  assert.deepEqual(run(t, 'process("opencode serve")', 'gone()', 5000), [
    11,
    'OPENCODE_LOCAL_CHECK PORT_MISMATCH 5000 NONE 4096',
  ])
})

test('only escalate for the same unresponsive process after the grace period', python, (t) => {
  const kill = 'if sig == signal.SIGKILL: gone()'
  const reuse =
    'def reuse(pid):\n    process(start=90)\n    return pid + 100\nos.pidfd_open = reuse'
  assert.deepEqual(run(t, reuse), [11, 'OPENCODE_LOCAL_CHECK PROCESS_CHANGED 4096 NONE'])
  assert.deepEqual(run(t, 'os.kill = None', kill), [0, 'TERM 0\nKILL 5.0'])
  assert.deepEqual(run(t, 'del os.pidfd_open', 'pass'), [13, 'TERM 0\nKILL 5.0'])
  for (const [change, code, kind] of [
    ['process(start=71)', 15, 'PORT_REUSED'],
    ['listen(tcp_row(inode=30))', 15, 'LISTENER_CHANGED'],
    ['process(pid=45)', 11, 'MULTIPLE_OWNERS'],
    ['process("opencode run")', 11, 'NOT_OPENCODE'],
    ['gone(); listen(tcp_row(inode=32))', 15, 'PORT_REUSED'],
  ]) {
    const output = run(t, '', change)
    assert.deepEqual(output, [code, 'TERM 0\nOPENCODE_LOCAL_CHECK ' + kind + ' 4096 TERM'])
    const explanation = inspectionFailure('stop', code, output[1].split('\n').at(-1), 4096)
    assert.equal(explanation.stopUnsent, undefined)
    assert.match(explanation.message, /已请求正常停止.*未强制/)
  }
  const afterKill = run(t, '', 'if sig == signal.SIGKILL: process(start=71)')
  assert.deepEqual(afterKill, [15, 'TERM 0\nKILL 5.0\nOPENCODE_LOCAL_CHECK PORT_REUSED 4096 KILL'])
  assert.match(
    inspectionFailure('stop', 15, afterKill[1].split('\n').at(-1), 4096).message,
    /已请求强制停止/,
  )
})

function discover(t, setup, saved, launch = '', resume = false) {
  return run(t, setup, 'assert False', 4096, discoverScript(saved, launch, resume))
}

const noLaunch = `
import socket, subprocess
def unexpected(*args, **kwargs):
    raise AssertionError("unexpected allocation or launch")
socket.socket = subprocess.Popen = unexpected
`

test(
  'a conflicting candidate can only yield to one independently verified managed service',
  python,
  (t) => {
    const dual =
      noLaunch +
      `
process("node editor-server", "node")
Path("44/fd/5").symlink_to("socket:[30]")
Path("net/tcp6").write_text("local_address\\n" + tcp_row(addr="0"*31+"1", inode=30))
`
    const managed =
      dual +
      `
listen(tcp_row() + tcp_row(port=30123, inode=21))
process("opencode serve --port 30123", pid=45, inode=21)
Path("45/environ").write_bytes(b"OPENCODE_LOCAL_MANAGED_PORT=30123")
`
    const multiple = [11, 'OPENCODE_LOCAL_CHECK MULTIPLE_LISTENERS 4096 NONE']
    assert.deepEqual(discover(t, dual, 4096, 'start'), multiple)
    assert.deepEqual(discover(t, managed, 4096, 'start', true), multiple)
    for (const resume of [false, 'managed']) {
      assert.deepEqual(
        run(t, managed, 'assert False', 4096, discoverScript(4096, 'start', resume, true)),
        [0, 'OPENCODE_LOCAL_SOURCE managed\nOPENCODE_LOCAL_PORT 30123'],
      )
      // A failed check of a different candidate must not replace the original
      // error's reason or port, or proceed to launching a service.
      assert.deepEqual(
        discover(t, managed + '\nprocess(pid=46, inode=21)', 4096, 'start', resume),
        multiple,
      )
    }
    const alsoMarked =
      managed +
      `
process("opencode serve --port 4096")
Path("44/environ").write_bytes(b"OPENCODE_LOCAL_MANAGED_PORT=4096")
`
    assert.deepEqual(discover(t, alsoMarked, undefined, 'start'), [0, 'OPENCODE_LOCAL_PORT 30123'])
    const twoGood =
      managed +
      `
listen(tcp_row() + tcp_row(port=30123, inode=21) + tcp_row(port=30124, inode=22))
process("opencode serve --port 30124", pid=46, inode=22)
Path("46/environ").write_bytes(b"OPENCODE_LOCAL_MANAGED_PORT=30124")
`
    assert.deepEqual(discover(t, twoGood, 4096, 'start', 'managed'), [17, ''])
  },
)

test(
  'only a verified listener or its actual launcher can supply a management marker',
  python,
  (t) => {
    const unrelated =
      noLaunch +
      `
listen(tcp_row() + tcp_row(port=30123, inode=21))
process("node /opt/opencode serve --port 30123", "node", pid=45, inode=22)
Path("45/environ").write_bytes(b"OPENCODE_LOCAL_MANAGED_PORT=30123")
process("opencode serve --port 30123", pid=46, inode=21)
`
    const failure = [11, 'OPENCODE_LOCAL_CHECK MANAGED_MISMATCH 30123 NONE']
    assert.deepEqual(discover(t, unrelated, undefined, 'start'), failure)
    assert.equal(inspectionFailure('discovery', ...failure).reason, 'DISCOVERY_MANAGED_MISMATCH')
    const child =
      unrelated +
      `
with open("46/status", "a") as f:
    f.write("PPid:\\t45\\n")
`
    assert.deepEqual(discover(t, child, undefined, 'start'), [0, 'OPENCODE_LOCAL_PORT 30123'])
    const pending = unrelated + '\nlisten(tcp_row())'
    assert.deepEqual(discover(t, pending, undefined, 'start'), failure)
    assert.deepEqual(discover(t, pending, 30123, 'start', 'managed'), failure)
  },
)

test(
  'resume never falls back to an unmarked default or launches on a replacement port',
  python,
  (t) => {
    const occupied =
      noLaunch +
      `
listen(tcp_row() + tcp_row(port=30001, inode=21))
process("node editor-server", "node", pid=45, inode=21)
`
    const busy = [11, 'OPENCODE_LOCAL_CHECK PORT_BUSY 30001 NONE']
    assert.equal(inspectionFailure('discovery', ...busy).reason, 'DISCOVERY_PORT_BUSY')
    for (const resume of [true, 'managed']) {
      assert.deepEqual(discover(t, noLaunch, 30001, '', resume), [16, ''])
      assert.deepEqual(discover(t, occupied, 30001, 'start', resume), busy)
      const race =
        noLaunch +
        `
import errno
class Busy:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def bind(self, address):
        assert address == ("127.0.0.1", 30001)
        raise OSError(errno.EADDRINUSE, "busy")
socket.socket = Busy
`
      assert.deepEqual(discover(t, race, 30001, 'start', resume), busy)
    }
    const managed =
      noLaunch + '\nPath("44/environ").write_bytes(b"OPENCODE_LOCAL_MANAGED_PORT=4096")'
    assert.deepEqual(discover(t, managed, 30001, '', true), [16, ''])
    assert.deepEqual(discover(t, managed, 30001, '', 'managed'), [0, 'OPENCODE_LOCAL_PORT 4096'])
  },
)

test(
  'only reuse a saved, uniquely managed or default service with matching user, executable and socket',
  python,
  (t) => {
    const other = `
listen(tcp_row() + tcp_row(port=30123, inode=21))
process("opencode serve --port 30123", pid=45, inode=21)`
    const managed = other + '\nPath("45/environ").write_bytes(b"OPENCODE_LOCAL_MANAGED_PORT=30123")'
    for (const [setup, saved, source, selected] of [
      [managed, 4096, 'saved', 4096],
      [managed, undefined, 'managed', 30123],
      [other, undefined, 'default', 4096],
    ]) {
      assert.deepEqual(
        run(t, setup, 'assert False', 4096, discoverScript(saved, '', false, true)),
        [0, 'OPENCODE_LOCAL_SOURCE ' + source + '\nOPENCODE_LOCAL_PORT ' + selected],
      )
    }
    const expected = (port) => [0, 'OPENCODE_LOCAL_PORT ' + port]
    assert.deepEqual(discover(t, ''), expected(4096))
    assert.deepEqual(discover(t, 'process("opencode serve --port 0")'), expected(4096))
    assert.deepEqual(discover(t, other), expected(4096))
    assert.deepEqual(discover(t, other, 30123), expected(30123))
    assert.deepEqual(discover(t, other, 32451), expected(4096))
    assert.deepEqual(discover(t, managed), expected(30123))
    assert.deepEqual(discover(t, managed, 32451), expected(30123))
    assert.deepEqual(discover(t, managed, 4096), expected(4096))
    assert.deepEqual(discover(t, managed, 32451, '', true), [16, ''])
    assert.deepEqual(
      discover(
        t,
        managed + '\nPath("44/environ").write_bytes(b"OPENCODE_LOCAL_MANAGED_PORT=4096")',
      ),
      [17, ''],
    )
    for (const [setup, code, kind, extra = ''] of [
      ['process("other serve --port 4096", "other")', 16],
      ['listen("")', 16],
      ['listen(tcp_row(uid=os.getuid()+1))', 16],
      ['listen(tcp_row(addr="00000000"))', 11, 'ADDRESS'],
      ['listen(tcp_row() + tcp_row(inode=21))', 11, 'MULTIPLE_LISTENERS'],
      ['process(pid=45)', 11, 'MULTIPLE_OWNERS'],
      ['process("opencode serve --port 14096")', 11, 'PORT_MISMATCH', ' 14096'],
      ['Path("net/tcp").unlink()', 14, 'PROC'],
    ])
      assert.deepEqual(
        discover(t, setup),
        [code, kind ? 'OPENCODE_LOCAL_CHECK ' + kind + ' 4096 NONE' + extra : ''],
        setup,
      )
    assert.deepEqual(
      discover(t, 'process("opencode serve -p 2000", pid=45, inode=21)'),
      expected(4096),
    )
    assert.deepEqual(
      discover(t, other + '\nprocess("opencode serve --port 31000", pid=45, inode=21)', 30123),
      [11, 'OPENCODE_LOCAL_CHECK PORT_MISMATCH 30123 NONE 31000'],
    )
  },
)

test(
  'allocate only on loopback conflict and verify the new listener without signalling occupants',
  python,
  (t) => {
    const conflict = `
import socket, subprocess, errno
process("other --port 4096", "other")
class Socket:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def bind(self, addr):
        assert addr[0] == "127.0.0.1"
        if addr[1] == 4096:
            raise OSError(errno.EADDRINUSE, "busy")
        assert addr[1] == 0
    def getsockname(self): return ("127.0.0.1", 41234)
socket.socket = Socket
class Child:
    def __init__(self, args, stdin, stdout, stderr):
        assert args == ["sh", "-s"]
        self.stdin = self
    def write(self, data):
        assert data == b"port=41234\\nstart-script"
    def close(self): pass
    def poll(self):
        if now > 0.3:
            process("opencode serve --port 41234", pid=45, inode=21)
            listen(tcp_row() + tcp_row(port=41234, inode=21))
        return 102
subprocess.Popen = Child`
    const launching = 'OPENCODE_LOCAL_LAUNCH 41234'
    const started = launching + '\nOPENCODE_LOCAL_PORT 41234 started'
    assert.deepEqual(discover(t, conflict, undefined, 'start-script'), [0, started])
    const collision =
      conflict +
      `
Path("net/tcp6").write_text("local_address\\n" + tcp_row(port=41233, inode=31, addr="0"*31+"1"))
ports = iter([41233, 41234])
Socket.getsockname = lambda self: ("127.0.0.1", next(ports))
`
    assert.deepEqual(discover(t, collision, undefined, 'start-script'), [0, started])
    const exhausted = collision + '\nports = iter([41233] * 8)'
    assert.deepEqual(discover(t, exhausted, undefined, 'start-script'), [
      11,
      'OPENCODE_LOCAL_CHECK PORT_BUSY 41233 NONE',
    ])
    const exact =
      conflict +
      `
def original(self, addr):
    assert addr == ("127.0.0.1", 41234)
Socket.bind = original
`
    for (const resume of [true, 'managed'])
      assert.deepEqual(discover(t, exact, 41234, 'start-script', resume), [0, started])
    assert.deepEqual(discover(t, conflict, undefined), [16, ''])
    assert.deepEqual(
      discover(t, conflict + '\nChild.poll = lambda self: 101', undefined, 'start-script'),
      [101, launching + '\nOPENCODE_LOCAL_EXIT 101'],
    )
    assert.deepEqual(
      discover(t, conflict + '\nChild.poll = lambda self: 42', undefined, 'start-script'),
      [18, launching + '\nOPENCODE_LOCAL_EXIT 42'],
    )
    assert.deepEqual(
      discover(t, conflict + '\nChild.poll = lambda self: None', undefined, 'start-script'),
      [19, launching],
    )
    assert.deepEqual(
      discover(t, conflict + '\nlisten(tcp_row(uid=os.getuid()+1))', undefined, 'start-script'),
      [0, started],
    )
  },
)
