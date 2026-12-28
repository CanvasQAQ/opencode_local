'use strict'

// This command is constant. The project and argv travel as a single JSON line
// over stdin, never as shell source. Keep the pipe open for the lifetime of
// the turn. EOF (including a lost SSH client) asks the supervisor to stop only
// the process group it created. Nothing is installed on the remote machine.
const program = `
import json, os, select, shutil, signal, subprocess, sys

request = json.loads(sys.stdin.buffer.readline())
directory, argv = request["directory"], request["argv"]
try:
    os.chdir(directory)
    if os.getcwd() != directory:
        sys.exit(111)
except OSError:
    sys.exit(111)
os.environ["PWD"] = directory

paths = [p for p in os.get_exec_path() if os.path.isabs(p)]
paths.append(os.path.expanduser("~/.local/bin"))
os.environ["PATH"] = os.pathsep.join(paths)
for candidate in request.get("candidates", []):
    binary = os.path.join(candidate, argv[0]) if os.path.isdir(candidate) else candidate
    if os.path.isfile(binary) and os.access(binary, os.X_OK):
        break
else:
    binary = shutil.which(argv[0])
if not binary:
    sys.exit(112)

cancelled = False
def interrupted(signum, frame):
    global cancelled
    cancelled = True

signal.signal(signal.SIGHUP, interrupted)
signal.signal(signal.SIGTERM, interrupted)
if cancelled or select.select([sys.stdin], [], [], 0)[0]:
    sys.exit(113)
try:
    diagnostics = subprocess.STDOUT if request.get("inspect") else subprocess.DEVNULL
    child = subprocess.Popen([binary, *argv[1:]], stdin=subprocess.DEVNULL,
                             stderr=diagnostics, start_new_session=True)
except (OSError, ValueError, UnicodeError):
    sys.exit(115)
try:
    while child.poll() is None:
        if cancelled or select.select([sys.stdin], [], [], 0.2)[0]:
            sys.exit(113)
    sys.exit(0 if child.returncode == 0 else 114)
finally:
    if child.poll() is None:
        try:
            os.killpg(child.pid, signal.SIGTERM)
            child.wait(timeout=1)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()
        except ProcessLookupError:
            pass
`
// csh/tcsh reject literal newlines in quoted commands. Encode only the fixed
// supervisor so stdin remains available for the JSON request and EOF on stop.
const encoded = Buffer.from(program).toString('base64')
const command = `exec python3 -I -c 'import base64;exec(base64.b64decode("${encoded}"))'`

async function runAgentProcess(start, request, onLine, signal) {
  signal.throwIfAborted()
  const { child, closed } = start(command, {
    onOutput: onLine,
    outputLimit: request.inspect ? 256 * 1024 : 16 * 1024 * 1024,
  })
  let timer
  function stop() {
    child.stdin.end()
    timer = setTimeout(() => child.kill(), 3000)
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    child.stdin.write(JSON.stringify(request) + '\n')
    const { code, diagnostic } = await closed
    signal.throwIfAborted()
    if (diagnostic) throw diagnostic
    if (code === 111) throw Error('远端目录已变化，请重新打开项目')
    if (code === 112) throw Error('远端未找到 ' + request.argv[0] + '，请检查安装和 PATH')
    if (code === 113) throw Error('远端进程中断，请核对任务状态')
    if (code === 115) throw Error('无法启动远端程序，请检查执行权限和运行环境')
    if (code === 126 || code === 127) throw Error('无法启动远端程序，请检查 python3')
    if (code === 255) throw Error('连接中断，请先核对任务状态')
    return code
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
module.exports = { command, runAgentProcess }
