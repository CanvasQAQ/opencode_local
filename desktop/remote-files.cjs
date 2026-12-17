'use strict'

const { createHash } = require('node:crypto')
const { isUtf8 } = require('node:buffer')
const { validID } = require('./plugin-manifest.cjs')

const maxBytes = 2 * 1024 * 1024
const maxHeader = 32768
const maxReply = 48 * 1024
const isHash = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const encode = (s) => Buffer.from(s).toString('base64')

// The remote command is fixed. Only base64 literals travel with the program over stdin.
// Python's isolated mode ignores PYTHONPATH and excludes the project from import lookup.
function pluginInput({ directory, id, action, expected, source, revision }) {
  if (
    !validID(id) ||
    typeof directory !== 'string' ||
    !directory.isWellFormed() ||
    Buffer.byteLength(directory) > 4096 ||
    !directory.startsWith('/') ||
    /[\p{Cc}\p{Cf}]/u.test(directory) ||
    (directory !== '/' &&
      directory
        .slice(1)
        .split('/')
        .some((s) => !s || s === '.' || s === '..'))
  )
    throw Error('远端插件标识或项目路径无效')
  if (
    !['check', 'install', 'remove'].includes(action) ||
    (revision !== undefined &&
      (typeof revision !== 'string' || !/^[0-9a-f]{16}$/.test(revision))) ||
    (action === 'install' &&
      (typeof source !== 'string' ||
        !source.trim() ||
        !source.isWellFormed() ||
        Buffer.byteLength(source) > maxBytes ||
        (expected !== null && !isHash(expected)))) ||
    (action === 'remove' && !isHash(expected))
  )
    throw Error('远端插件操作无效，请重新检测插件')
  const request = encode(
    JSON.stringify({
      directory,
      id,
      revision,
      action,
      expected: action === 'check' ? null : expected,
    }),
  )
  const content = action === 'install' ? encode(source) : ''
  return `import base64, errno, fcntl, hashlib, json, os, re, stat, sys
req = json.loads(base64.b64decode("${request}").decode("utf8"))
source = base64.b64decode("${content}")
action = req["action"]
base = "chamber-" + req["id"]
target = base + ("@" + req["revision"] if "revision" in req else "") + ".js"
pattern = re.compile(re.escape(base) + r"(?:@[0-9a-f]{16})?\\.js")

# Pin every component before descending. A renamed directory cannot redirect
# a subsequent open, rename or unlink through a replacement symlink.
def descend(part):
    fd = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW | getattr(os, "O_PATH", os.O_RDONLY))
    os.fchdir(fd)
    os.close(fd)

def current():
    name = None
    for entry in os.scandir("."):
        if pattern.fullmatch(entry.name):
            if name is not None:
                sys.exit(26)
            name = entry.name
    return name

def read(name):
    if name is None:
        return None, None
    try:
        info = os.stat(name, follow_symlinks=False)
    except FileNotFoundError:
        sys.exit(22)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > ${maxBytes}:
        sys.exit(21)
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        if not os.path.samestat(info, os.fstat(fd)):
            sys.exit(22)
        body = f.read(${maxBytes} + 1)
    if len(body) != info.st_size:
        sys.exit(22)
    return hashlib.sha256(body).hexdigest(), body

def report(digest=None, body=None):
    header = None
    if body is not None:
        line = body.partition(b"\\n")[0].rstrip(b"\\r")
        if len(line) <= ${maxHeader}:
            header = base64.b64encode(line).decode("ascii")
    print(json.dumps(dict(hash=digest, header=header, writable=os.access(".", os.W_OK | os.X_OK))))

def verified():
    name = current()
    if read(name)[0] != req["expected"]:
        sys.exit(22)
    return name

def install():
    tmp = ".chamber-" + os.urandom(16).hex() + ".tmp"
    fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(source)
            f.flush()
            os.fsync(fd)
            created = os.fstat(fd)
        name = verified()
        if name == target:
            os.replace(tmp, name)
            tmp = None
            return
        # Different module paths force a fresh import on package upgrades.
        # Link without clobbering any concurrent creation, then retire the old file.
        os.link(tmp, target, follow_symlinks=False)
        try:
            os.unlink(tmp)
            tmp = None
            if name is not None:
                if read(name)[0] != req["expected"]:
                    sys.exit(22)
                os.unlink(name)
        except BaseException:
            if os.path.samestat(created, os.stat(target, follow_symlinks=False)):
                os.unlink(target)
            raise
    finally:
        if tmp:
            os.unlink(tmp)

def run():
    os.chdir("/")
    for part in req["directory"].encode("utf8").split(b"/"):
        if part:
            descend(part)
    for part in (".opencode", "plugins"):
        if action == "install" and req["expected"] is None:
            try:
                os.mkdir(part, 0o700)
            except FileExistsError:
                pass
        try:
            descend(part)
        except FileNotFoundError:
            if action == "check":
                return report()
            sys.exit(22)
    # Serialize competing clients without leaving a lock file in the project.
    lock = os.open(".", os.O_RDONLY | os.O_DIRECTORY)
    mode = fcntl.LOCK_SH if action == "check" else fcntl.LOCK_EX
    fcntl.flock(lock, mode | fcntl.LOCK_NB)
    if action == "install":
        install()
    elif action == "remove":
        os.unlink(verified())
    report(*read(current()))

try:
    run()
except OSError as e:
    if e.errno in (errno.ENOTDIR, errno.ELOOP):
        sys.exit(21)
    if e.errno in (errno.EEXIST, errno.EAGAIN):
        sys.exit(22)
    if e.errno in (errno.EACCES, errno.EPERM, errno.EROFS):
        sys.exit(23)
    if e.errno == errno.ENOENT:
        sys.exit(24)
    sys.exit(25)
`
}

function pluginResult(code, output, request) {
  if (code === 126 || code === 127) throw Error('请检查远端 SSH 环境是否可运行 python3')
  if (code === 21) throw Error('远端插件路径包含链接、非常规文件或文件过大，已停止操作')
  if (code === 22) throw Error('远端插件已变化或正在更新，请重新检测')
  if (code === 23) throw Error('无法访问远端插件目录，请检查 SSH 用户权限')
  if (code === 24) throw Error('找不到远端项目目录，请检查 SSH 主机与服务端路径')
  if (code === 26) throw Error('发现多个同名服务端插件，请先检查项目的 .opencode/plugins 目录')
  if (code !== 0) throw Error('远端插件操作失败，请检查 SSH 环境和目录权限后重新检测')
  const invalid = Error('远端插件响应无效，请重新检测')
  if (Buffer.byteLength(output) > maxReply) throw invalid
  let data
  try {
    data = JSON.parse(output)
  } catch {
    throw invalid
  }
  const { hash, header, writable } = data ?? {}
  if (
    typeof writable !== 'boolean' ||
    (hash !== null && !isHash(hash)) ||
    (hash === null && header !== null) ||
    (request.action === 'remove' && hash !== null) ||
    (request.action === 'install' &&
      hash !== createHash('sha256').update(request.source).digest('hex'))
  )
    throw invalid
  let line = null
  if (header !== null) {
    if (typeof header !== 'string') throw invalid
    const bytes = Buffer.from(header, 'base64')
    if (bytes.length > maxHeader || encode(bytes) !== header || bytes.includes(10)) throw invalid
    if (isUtf8(bytes)) line = bytes.toString('utf8')
  }
  return { hash, writable, header: line }
}

module.exports = { pluginInput, pluginResult, maxReply }
