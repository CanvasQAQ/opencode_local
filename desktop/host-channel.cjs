'use strict'

const maxBytes = 256 * 1024
// Python's ASCII JSON encoding can use six characters per input byte.
const lineLimit = maxBytes * 6 + 4096
const concurrency = 4
const deadlineMs = 10000
const cooldownMs = 3000

// One isolated Python supervisor per active SSH session. Only the fixed program
// reaches the login shell. The request (including headers and body) is JSON on
// stdin. Each job has a separate process group so cancelling a slow command or
// DNS lookup leaves both the shared channel and unrelated requests alive.
const program = String.raw`
import http.client, json, os, select, signal, stat, subprocess, sys, time, urllib.parse

LIMIT = ${maxBytes}

def bounded(data):
    if len(data) > LIMIT:
        raise OverflowError()
    return data

def expand(path):
    if path.startswith("~/"):
        return os.path.join(os.path.expanduser("~"), path[2:].lstrip("/"))
    return path

def file_request(q):
    path = expand(q["path"])
    if not path.startswith("/"):
        path = os.path.join(q["directory"], path)
    parts = [s for s in path.split("/") if s and s != "."]
    if ".." in parts or not path.startswith("/"):
        raise ValueError()
    # Resolve each directory without following links. The worker's cwd pins
    # each open directory even if its name changes before the next open.
    os.chdir("/")
    name = parts.pop() if parts else "."
    for part in parts:
        fd = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, "O_PATH", os.O_RDONLY))
        os.fchdir(fd)
        os.close(fd)
    info = os.stat(name, follow_symlinks=False)
    regular = stat.S_ISREG(info.st_mode)
    if q["op"] == "stat":
        kind = "file" if regular else "directory" if stat.S_ISDIR(info.st_mode) else "other"
        return dict(type=kind, size=info.st_size, mtimeMs=info.st_mtime_ns // 1000000)
    if not regular:
        raise ValueError()
    if info.st_size > LIMIT:
        raise OverflowError()
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as src:
        if not os.path.samestat(info, os.fstat(fd)):
            raise ValueError()
        return bounded(src.read(LIMIT + 1)).decode("utf8")

def execute(q):
    os.chdir(q["directory"])
    if os.getcwd() != q["directory"]:
        raise ValueError()
    os.environ["PWD"] = q["directory"]
    paths = [p for p in os.get_exec_path() if os.path.isabs(p)]
    os.environ["PATH"] = os.pathsep.join(paths) or os.defpath
    proc = subprocess.Popen([expand(q["program"]), *q["args"]], stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    stdout, stderr = bytearray(), bytearray()
    streams = {proc.stdout: stdout, proc.stderr: stderr}
    while streams:
        for stream in select.select(list(streams), [], [])[0]:
            chunk = os.read(stream.fileno(), 65536)
            if not chunk:
                del streams[stream]
            elif len(stdout) + len(stderr) + len(chunk) > LIMIT:
                raise OverflowError()
            else:
                streams[stream].extend(chunk)
    return dict(code=proc.wait(), stdout=stdout.decode("utf8", "replace"),
                stderr=stderr.decode("utf8", "replace"))

def fetch(q):
    url = urllib.parse.urlsplit(q["url"])
    # Direct connection, default TLS verification, no implicit proxy, cookies
    # or redirects to addresses outside the approved endpoint.
    client = {"http": http.client.HTTPConnection, "https": http.client.HTTPSConnection}[url.scheme]
    conn = client(url.hostname, url.port, timeout=${deadlineMs / 1000})
    path = url.path or "/"
    if url.query:
        path += "?" + url.query
    body = q["body"].encode("utf8") if "body" in q else None
    conn.request(q["method"], path, body=body, headers=q["headers"])
    with conn.getresponse() as res:
        data = bounded(res.read(LIMIT + 1))
        return dict(status=res.status, ok=200 <= res.status < 300, body=data.decode("utf8", "replace"))

operations = {"readText": file_request, "stat": file_request, "exec": execute, "fetch": fetch}
jobs = {}

def start(req):
    reader, writer = os.pipe()
    pid = os.fork()
    if not pid:
        try:
            os.setpgid(0, 0)
            null = os.open(os.devnull, os.O_RDWR)
            os.dup2(null, 0)
            os.dup2(null, 2)
            os.close(null)
            os.dup2(writer, 1)
            os.close(writer)
            os.close(reader)
            for other in jobs:
                os.close(other)
            q = req["request"]
            try:
                reply = dict(result=operations[q["op"]](q))
            except OverflowError:
                reply = dict(error="limit")
            except Exception:
                reply = dict(error="failed")
            print(json.dumps(reply), flush=True)
        finally:
            os._exit(0)
    os.close(writer)
    # Both sides set the group, so immediate cancellation cannot miss it.
    os.setpgid(pid, pid)
    jobs[reader] = (req["id"], pid, time.monotonic() + ${deadlineMs / 1000})

def finish(reader, error=None):
    key, pid, _ = jobs.pop(reader)
    try:
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        # macOS reports EPERM if the only member has already exited.
        pass
    os.waitpid(pid, 0)
    os.close(reader)
    if error:
        print(json.dumps(dict(id=key, error=error)), flush=True)

def stop(*args):
    raise SystemExit()

signal.signal(signal.SIGHUP, stop)
signal.signal(signal.SIGTERM, stop)
print("ALIGN_HOST_READY", flush=True)
pending = b""
try:
    while True:
        wait = max(0, min(job[2] for job in jobs.values()) - time.monotonic()) if jobs else None
        ready = select.select([0, *jobs], [], [], wait)[0]
        for fd, (key, _, deadline) in list(jobs.items()):
            if deadline <= time.monotonic():
                finish(fd, "timeout")
            elif fd in ready:
                # Workers only write a single bounded reply, after completion.
                with os.fdopen(fd, "rb", closefd=False) as pipe:
                    data = pipe.read(${lineLimit})
                finish(fd)
                reply = json.loads(data) if data else dict(error="failed")
                print(json.dumps(dict(id=key, **reply)), flush=True)
        if 0 in ready:
            chunk = os.read(0, 65536)
            if not chunk:
                break
            lines = (pending + chunk).split(b"\n")
            pending = lines.pop()
            for line in lines:
                req = json.loads(line.decode("utf8"))
                if "cancel" in req:
                    for fd, job in list(jobs.items()):
                        if job[0] == req["cancel"]:
                            finish(fd, "cancelled")
                elif len(jobs) < ${concurrency}:
                    start(req)
                else:
                    print(json.dumps(dict(id=req["id"], error="busy")), flush=True)
finally:
    for fd in list(jobs):
        finish(fd)
`

// Keep the remote shell command on one line, including on csh/tcsh hosts.
const encoded = Buffer.from(program).toString('base64')
const command = `exec python3 -I -B -X utf8 -c 'import base64;exec(base64.b64decode("${encoded}"))'`
const failed = {
  readText: '无法读取远端文件，请检查路径、权限和 UTF-8 编码',
  stat: '无法读取远端文件信息，请检查路径和权限',
  exec: '无法启动远端命令，请检查项目目录、程序和执行权限',
  fetch: '远端网络请求失败，请检查地址、网络和证书',
}
const errors = {
  limit: '远端响应超过 256 KiB',
  timeout: '远端请求超时，请核对执行结果',
  cancelled: '远端请求已取消',
  busy: '远端请求过多，请稍后重试',
}
const interrupted = () => Error('插件 SSH 通道已中断，请核对执行结果')

// Treat the SSH peer as untrusted. Only project known result fields, and
// check the decoded byte budget too (e.g. malformed UTF-8 replacement chars).
function checkedResult(op, result) {
  const text = (s) => typeof s === 'string' && Buffer.byteLength(s) <= maxBytes
  if (op === 'readText' && text(result)) return result
  if (!result || typeof result !== 'object') throw Error('插件 SSH 响应无效或超过 256 KiB')
  if (op === 'stat') {
    const { type, size, mtimeMs } = result
    if (
      ['file', 'directory', 'other'].includes(type) &&
      Number.isSafeInteger(size) &&
      size >= 0 &&
      Number.isFinite(mtimeMs)
    )
      return { type, size, mtimeMs }
  }
  if (op === 'exec') {
    const { code, stdout, stderr } = result
    if (
      Number.isInteger(code) &&
      text(stdout) &&
      text(stderr) &&
      Buffer.byteLength(stdout) + Buffer.byteLength(stderr) <= maxBytes
    )
      return { code, stdout, stderr }
  }
  if (op === 'fetch') {
    const { status, body } = result
    if (Number.isInteger(status) && status >= 100 && status <= 999 && text(body))
      return { status, ok: status >= 200 && status < 300, body }
  }
  throw Error('插件 SSH 响应无效或超过 256 KiB')
}

class HostChannel {
  #start
  #connection
  #pending = new Map()
  #next = 0
  #retryAt = 0

  constructor(start, signal) {
    this.#start = start
    signal.addEventListener('abort', () => this.#fail(Error(errors.cancelled)), { once: true })
  }

  #open() {
    if (Date.now() < this.#retryAt) throw Error('插件 SSH 通道暂不可用，请稍后重试')
    const connection = this.#start(command, {
      lineLimit,
      onOutput: (line) => {
        if (connection !== this.#connection) return
        if (!connection.ready) {
          // Ignore login banners. No request is sent before the helper is ready.
          if (line !== 'ALIGN_HOST_READY') return
          clearTimeout(connection.startup)
          connection.ready = true
          for (const job of this.#pending.values()) connection.child.stdin.write(job.input)
          return
        }
        try {
          const { id, result, error } = JSON.parse(line)
          const job = this.#pending.get(id)
          if (!job) throw interrupted()
          if (error)
            job.finish(Error(Object.hasOwn(errors, error) ? errors[error] : failed[job.op]))
          else job.finish(null, result)
        } catch {
          this.#fail(interrupted())
        }
      },
    })
    connection.startup = setTimeout(() => this.#fail(Error('启动插件 SSH 通道超时')), deadlineMs)
    connection.closed.then(({ code, diagnostic }) => {
      if (this.#connection !== connection) return
      const missing = code === 126 || code === 127
      this.#fail(
        diagnostic || (missing ? Error('请检查远端 SSH 环境是否可运行 python3') : interrupted()),
      )
    })
    this.#connection = connection
  }

  #fail(error) {
    const connection = this.#connection
    if (!connection) return
    clearTimeout(connection.startup)
    this.#connection = undefined
    this.#retryAt = Date.now() + cooldownMs
    // A command may already have run. Never replay in-flight requests on restart.
    for (const job of this.#pending.values()) job.finish(error)
    connection.child.stdin?.end()
    connection.child.kill()
  }

  async request(request, signal) {
    signal?.throwIfAborted()
    if (this.#pending.size >= concurrency) throw Error(errors.busy)
    // Encode Unicode hostnames and path components before Python's HTTP client.
    if (request.op === 'fetch') request = { ...request, url: new URL(request.url).href }
    if (!this.#connection) this.#open()
    const connection = this.#connection
    const id = ++this.#next
    const input = JSON.stringify({ id, request }) + '\n'
    const result = await new Promise((resolve, reject) => {
      const clear = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
      const finish = (error, result) => {
        clear()
        this.#pending.delete(id)
        if (error) reject(error)
        else resolve(result)
      }
      const cancel = (error) => {
        if (!connection.ready) return finish(error)
        clear()
        reject(error)
        // Retain the slot until the remote worker has stopped. A wedged pipe
        // must not accumulate an unbounded backlog of queued requests.
        timer = setTimeout(() => this.#fail(interrupted()), 1500)
        connection.child.stdin.write(JSON.stringify({ cancel: id }) + '\n')
      }
      const abort = () => cancel(Error(errors.cancelled))
      let timer = setTimeout(() => cancel(Error(errors.timeout)), deadlineMs)
      this.#pending.set(id, { input, finish, op: request.op })
      signal?.addEventListener('abort', abort, { once: true })
      if (connection.ready) connection.child.stdin.write(input)
    })
    return checkedResult(request.op, result)
  }
}

module.exports = { HostChannel, command }
