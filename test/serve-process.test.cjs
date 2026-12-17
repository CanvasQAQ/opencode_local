'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { stopScript, stopResult } = require('../desktop/serve-process.cjs')

const python = { skip: process.platform === 'win32' || !!spawnSync('python3', ['-V']).error }

// Only use a synthetic proc tree. Replace both ways of sending a signal and
// advance a fake clock instead of waiting for TERM and KILL timeouts.
function run(t, setup = '', onSignal = 'gone()', port = 4096) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-process-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const script = stopScript(port).replace('proc = "/proc"', 'proc = "."')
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
