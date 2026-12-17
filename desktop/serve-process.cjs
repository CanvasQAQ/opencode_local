'use strict'

// A launcher can exit after forking. Identify the actual remote listener, never
// the launcher PID, and keep the process inspection entirely on the SSH host.
function stopScript(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('服务端口无效')
  return String.raw`import errno, os, re, signal, sys, time

proc = "/proc"
port = ${port}
uid = os.geteuid()
loopback = "0100007F" if sys.byteorder == "little" else "7F000001"

def listener():
    found = None
    for table in ("tcp", "tcp6"):
        try:
            f = open(proc + "/net/" + table)
        except FileNotFoundError:
            if table == "tcp6":
                continue
            sys.exit(14)
        with f:
            if "local_address" not in f.readline():
                sys.exit(14)
            for line in f:
                cols = line.split()
                address, number = cols[1].split(":")
                if cols[3] != "0A" or int(number, 16) != port:
                    continue
                if table != "tcp" or address != loopback or found:
                    sys.exit(11)
                if int(cols[7]) != uid:
                    sys.exit(12)
                if int(cols[9]) <= 0:
                    sys.exit(11)
                found = "socket:[" + cols[9] + "]"
    return found

def owner(sock):
    pids = set()
    denied = False
    for entry in os.scandir(proc):
        if not entry.name.isdigit():
            continue
        try:
            if entry.stat().st_uid != uid:
                continue
            for fd in os.scandir(entry.path + "/fd"):
                try:
                    if os.readlink(fd.path) == sock:
                        pids.add(int(entry.name))
                        break
                except FileNotFoundError:
                    pass
        except (FileNotFoundError, ProcessLookupError):
            pass
        except PermissionError:
            # An unrelated same-user process can protect its own fd directory.
            denied = True
    if not pids and denied:
        sys.exit(12)
    if len(pids) != 1 or 1 in pids:
        sys.exit(11)
    return pids.pop()

def is_serve(path):
    with open(path + "/status", "rb") as f:
        if not any(line.split() == [b"Uid:"] + [str(uid).encode()] * 4 for line in f):
            sys.exit(12)
    with open(path + "/cmdline", "rb") as f:
        args = os.fsdecode(f.read()).rstrip("\0").split("\0")
    binary = r"\.?opencode(?:-linux-(?:x64|arm64)(?:-baseline)?(?:-musl)?)?"
    exe = re.sub(r" \(deleted\)$", "", os.path.basename(os.readlink(path + "/exe")))
    runtime = os.path.basename(args[0])
    if (exe == runtime == "bun") or {runtime, exe} <= {"node", "nodejs"}:
        args = args[1:]
    elif not re.fullmatch(binary, exe):
        return False
    if len(args) < 2 or not re.fullmatch(binary, os.path.basename(args[0])) or args[1] != "serve":
        return False
    ports = []
    for i, arg in enumerate(args[2:], 2):
        if arg == "--port":
            ports.append(args[i + 1] if i + 1 < len(args) else "")
        elif arg.startswith("--port="):
            ports.append(arg[7:])
        elif arg == "--" or arg.startswith(("-p", "--port")):
            return False
    return ports == [str(port)] or (not ports and port == 4096)

def start_time(path):
    try:
        with open(path + "/stat", "rb") as f:
            # Field 2 (comm) can contain spaces and parentheses. Field 22 is starttime.
            fields = f.read().rsplit(b")", 1)[1].split()
            return None if fields[0] == b"Z" else int(fields[19])
    except (FileNotFoundError, ProcessLookupError):
        return None

def stop():
    sock = listener()
    if not sock:
        sys.exit(10)
    pid = owner(sock)
    path = proc + "/" + str(pid)
    started = start_time(path)
    handle = None
    if hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal"):
        try:
            handle = os.pidfd_open(pid)
        except OSError as error:
            if error.errno != errno.ENOSYS:
                raise
    for sig, grace in ((signal.SIGTERM, 5), (signal.SIGKILL, 2)):
        if listener() != sock or owner(sock) != pid:
            sys.exit(15)
        if not started or not is_serve(path) or start_time(path) != started:
            sys.exit(11)
        if handle is not None:
            signal.pidfd_send_signal(handle, sig)
        else:
            os.kill(pid, sig)
        deadline = time.monotonic() + grace
        while time.monotonic() < deadline:
            if start_time(path) != started:
                sys.exit(15 if listener() else 0)
            time.sleep(0.1)
    sys.exit(13)

try:
    stop()
except PermissionError:
    sys.exit(12)
except (OSError, ValueError, IndexError):
    sys.exit(11)
`
}

function stopResult(code) {
  if (code === 0 || code === 10) return
  if (code === 12 || code === 126) throw Error('当前 SSH 用户没有权限管理该服务')
  if (code === 13) throw Error('停止服务超时，请检查远端进程')
  if (code === 14 || code === 127) throw Error('管理服务需要远端 Linux 的 python3 和 /proc 支持')
  if (code === 15) throw Error('端口监听进程已变化，请检查服务状态后重试')
  throw Error('无法确认该端口由唯一的 OpenCode serve 进程监听，请在远端检查')
}

module.exports = { stopScript, stopResult }
