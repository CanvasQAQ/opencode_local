'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { discoverScript, stopScript, stopResult } = require('../desktop/serve-process.cjs')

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
  for (const setup of [
    'process("opencode run serve --port 4096")',
    'process("opencode serve --port 14096")',
    'process("opencode serve --port=4096 --port 4096")',
    'process("other-opencode serve --port 4096")',
    'process("other opencode serve --port 4096", "other")',
    'process("opencode serve", "unrelated")',
    'process("node /opt/other.js opencode serve --port=4096", "node")',
    'process(pid=45)',
    'process(inode=22)',
    'listen(tcp_row() + tcp_row(inode=21))',
    'listen(tcp_row(addr="00000000"))',
    'listen(tcp_row(addr="0200007F"))',
    'Path("net/tcp6").write_text("local_address\\n" + tcp_row(addr="0"*32))',
  ])
    assert.deepEqual(run(t, setup), [11, ''], setup)
  assert.deepEqual(run(t, 'process("opencode serve")', 'gone()', 5000), [11, ''])
  assert.deepEqual(run(t, 'listen(tcp_row(uid=os.getuid()+1))'), [12, ''])
  assert.deepEqual(run(t, 'Path("44/status").write_text("Uid: -1 -1 -1 -1")'), [12, ''])
  assert.deepEqual(run(t, 'Path("net/tcp").unlink()'), [14, ''])
})

test('only escalate for the same unresponsive process after the grace period', python, (t) => {
  const kill = 'if sig == signal.SIGKILL: gone()'
  const reuse =
    'def reuse(pid):\n    process(start=90)\n    return pid + 100\nos.pidfd_open = reuse'
  assert.deepEqual(run(t, reuse), [11, ''])
  assert.deepEqual(run(t, 'os.kill = None', kill), [0, 'TERM 0\nKILL 5.0'])
  assert.deepEqual(run(t, 'del os.pidfd_open', 'pass'), [13, 'TERM 0\nKILL 5.0'])
  for (const change of ['process(start=71)', 'listen(tcp_row(inode=30))'])
    assert.deepEqual(run(t, '', change), [15, 'TERM 0'])
  assert.deepEqual(run(t, '', 'process(pid=45)'), [11, 'TERM 0'])
  assert.deepEqual(run(t, '', 'process("opencode run")'), [11, 'TERM 0'])
  assert.deepEqual(run(t, '', 'gone(); listen(tcp_row(inode=32))'), [15, 'TERM 0'])
})

function discover(t, setup, saved, launch = '', resume = false) {
  return run(t, setup, 'assert False', 4096, discoverScript(saved, launch, resume))
}

test(
  'only reuse a saved, uniquely managed or default service with matching user, executable and socket',
  python,
  (t) => {
    const other = `
listen(tcp_row() + tcp_row(port=30123, inode=21))
process("opencode serve --port 30123", pid=45, inode=21)`
    const managed = other + '\nPath("45/environ").write_bytes(b"OPENCODE_LOCAL_MANAGED_PORT=30123")'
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
    for (const [setup, code] of [
      ['process("other serve --port 4096", "other")', 16],
      ['listen("")', 16],
      ['listen(tcp_row(uid=os.getuid()+1))', 16],
      ['listen(tcp_row(addr="00000000"))', 11],
      ['listen(tcp_row() + tcp_row(inode=21))', 11],
      ['process(pid=45)', 11],
      ['process("opencode serve --port 14096")', 11],
      ['Path("net/tcp").unlink()', 14],
    ])
      assert.deepEqual(discover(t, setup), [code, ''], setup)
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
