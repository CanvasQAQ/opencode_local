'use strict'

// A launcher can exit after forking. Identify the actual remote listener, never
// the launcher PID, and keep the process inspection entirely on the SSH host.
function inspection(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('服务端口无效')
  return String.raw`import errno, os, re, signal, sys, time

proc = "/proc"
port = ${port}
uid = os.geteuid()
loopback = "0100007F" if sys.byteorder == "little" else "7F000001"
checked_port = port
sent = "NONE"

# Keep the original exit codes. Report only terminal failures, not skipped
# candidates from managed_ports(). Never return a command line or process ID.
class CheckFailed(SystemExit):
    def __init__(self, reason, code=11, declared=None):
        super().__init__(code)
        self.reason = reason
        self.declared = declared
        self.port = checked_port

    def report(self):
        extra = [] if self.declared is None else [self.declared]
        print("OPENCODE_LOCAL_CHECK", self.reason, self.port, sent, *extra)
        raise self

def listener(port, automatic=False):
    global checked_port
    checked_port = port
    found = None
    for table in ("tcp", "tcp6"):
        try:
            f = open(proc + "/net/" + table)
        except FileNotFoundError:
            if table == "tcp6":
                continue
            raise CheckFailed("PROC", 14)
        with f:
            if "local_address" not in f.readline():
                raise CheckFailed("PROC", 14)
            for line in f:
                cols = line.split()
                address, number = cols[1].split(":")
                if cols[3] != "0A" or int(number, 16) != port:
                    continue
                local = table == "tcp" and address == loopback
                if found:
                    raise CheckFailed("MULTIPLE_LISTENERS")
                if not automatic and not local:
                    raise CheckFailed("ADDRESS")
                if int(cols[7]) != uid:
                    if automatic:
                        found = (None, False)
                        continue
                    raise CheckFailed("OTHER_USER", 12)
                if int(cols[9]) <= 0:
                    raise CheckFailed("SOCKET")
                found = "socket:[" + cols[9] + "]"
                if automatic:
                    found = (found, local)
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
        raise CheckFailed("PERMISSION", 12)
    if not pids:
        raise CheckFailed("NO_OWNER")
    if len(pids) != 1:
        raise CheckFailed("MULTIPLE_OWNERS")
    if 1 in pids:
        raise CheckFailed("SYSTEM_PROCESS")
    return pids.pop()

def serve_port(path):
    binary = r"\.?opencode(?:-linux-(?:x64|arm64)(?:-baseline)?(?:-musl)?)?"
    exe = re.sub(r" \(deleted\)$", "", os.path.basename(os.readlink(path + "/exe")))
    if exe not in ("node", "nodejs", "bun") and not re.fullmatch(binary, exe):
        return None
    with open(path + "/status", "rb") as f:
        if not any(line.split() == [b"Uid:"] + [str(uid).encode()] * 4 for line in f):
            raise CheckFailed("UNVERIFIED_USER", 12)
    with open(path + "/cmdline", "rb") as f:
        args = os.fsdecode(f.read()).rstrip("\0").split("\0")
    runtime = os.path.basename(args[0])
    if (exe == runtime == "bun") or {runtime, exe} <= {"node", "nodejs"}:
        args = args[1:]
    elif not re.fullmatch(binary, exe):
        return None
    if len(args) < 2 or not re.fullmatch(binary, os.path.basename(args[0])) or args[1] != "serve":
        return None
    ports = []
    for i, arg in enumerate(args[2:], 2):
        if arg == "--port":
            ports.append(args[i + 1] if i + 1 < len(args) else "")
        elif arg.startswith("--port="):
            ports.append(arg[7:])
        elif arg == "--" or arg.startswith(("-p", "--port")):
            raise CheckFailed("PORT_ARGUMENT")
    if not ports:
        return 4096
    if len(ports) == 1 and re.fullmatch("0|[1-9][0-9]{0,4}", ports[0]) and int(ports[0]) <= 65535:
        return int(ports[0])
    raise CheckFailed("PORT_ARGUMENT")
`
}

function stopScript(port) {
  return String.raw`${inspection(port)}

def start_time(path):
    try:
        with open(path + "/stat", "rb") as f:
            # Field 2 (comm) can contain spaces and parentheses. Field 22 is starttime.
            fields = f.read().rsplit(b")", 1)[1].split()
            return None if fields[0] == b"Z" else int(fields[19])
    except (FileNotFoundError, ProcessLookupError):
        return None

def stop():
    global sent
    sock = listener(port)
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
        if listener(port) != sock or owner(sock) != pid:
            raise CheckFailed("LISTENER_CHANGED", 15)
        if not started:
            raise CheckFailed("START_TIME")
        declared = serve_port(path)
        if declared is None:
            raise CheckFailed("NOT_OPENCODE")
        if declared != port:
            raise CheckFailed("PORT_MISMATCH", declared=declared)
        if start_time(path) != started:
            raise CheckFailed("PROCESS_CHANGED")
        if handle is not None:
            signal.pidfd_send_signal(handle, sig)
        else:
            os.kill(pid, sig)
        sent = "TERM" if sig == signal.SIGTERM else "KILL"
        deadline = time.monotonic() + grace
        while time.monotonic() < deadline:
            if start_time(path) != started:
                if listener(port):
                    raise CheckFailed("PORT_REUSED", 15)
                sys.exit(0)
            time.sleep(0.1)
    sys.exit(13)

try:
    stop()
except CheckFailed as failure:
    failure.report()
except PermissionError:
    CheckFailed("PERMISSION", 12).report()
except (OSError, ValueError, IndexError):
    CheckFailed("CHECK_FAILED").report()
`
}

// The remote host supplies a classification, never text for the UI. A marker
// can explain a failure but cannot change the outcome of a service operation.
// prettier-ignore
const checks = {
  MULTIPLE_LISTENERS: [11, '{port}有多条监听记录', '同一端口出现了多条记录，无法选出要管理的服务。'],
  ADDRESS: [11, '{port}的监听地址与 127.0.0.1 不符', 'Align 只能自动识别和管理绑定到远端 127.0.0.1 的服务。'],
  SOCKET: [11, '{port}缺少用于查找程序的标识', '系统的端口列表中缺少有效的监听标识。'],
  NO_OWNER: [11, '{port}正在使用，但找不到对应的进程', '当前 SSH 账号下没有找到与监听记录对应的进程。'],
  MULTIPLE_OWNERS: [11, '多个进程正共用{port}', '多个进程共用同一个监听端口，无法确定要管理哪个进程。'],
  SYSTEM_PROCESS: [11, '系统主进程正在使用{port}', '为保护远端系统，Align 不会管理系统主进程。'],
  START_TIME: [11, '无法核实{port}上进程的启动时间', '无法确认进程在检查期间是否已退出或被替换。'],
  PROCESS_CHANGED: [11, '{port}的进程在检查期间发生了变化', '重新检查时，进程启动时间已变化或无法读取。'],
  NOT_OPENCODE: [11, '{port}上的程序无法确认为 OpenCode 服务', '程序名称或启动方式与可识别的 OpenCode 服务不符。'],
  PORT_ARGUMENT: [11, '无法核实{port}上服务的启动端口', '从服务的启动参数中无法确定一个有效端口。'],
  PORT_MISMATCH: [11, '{port}与服务的启动端口 {declared} 不一致', 'Align 按服务启动参数核对端口，未指定时按默认端口 4096 核对。'],
  MANAGED_MISMATCH: [11, '无法确认{port}由 Align 启动的服务使用', '带有管理标记的程序与端口上的实际服务无法对应，已暂停自动选择。'],
  PORT_BUSY: [11, '{port}已被占用，未启动新服务', '没有可安全使用的空闲端口，Align 未改动占用端口的程序。'],
  CHECK_FAILED: [11, '无法确认哪个程序正在使用{port}', '远端检查未能完成，无法判断该程序是否可以安全管理。'],
  OTHER_USER: [12, '其他账号正在使用{port}', '监听端口的账号与当前 SSH 账号不同。'],
  UNVERIFIED_USER: [12, '无法核实{port}上的进程属于哪个账号', '无法确认进程完全由当前 SSH 账号运行。'],
  PERMISSION: [12, '当前 SSH 用户没有足够权限管理{port}上的进程', '远端系统拒绝当前 SSH 账号访问或管理相关进程。'],
  PROC: [14, '无法读取远端端口列表，无法确认{port}的状态', '自动检查需要远端 Linux 提供可读取的端口列表。'],
  LISTENER_CHANGED: [15, '{port}的监听状态在检查期间发生了变化', '复查时，端口的监听记录或对应进程已经改变。'],
  PORT_REUSED: [15, '{port}仍有程序在监听', '原进程的状态已变化，无法确认现在使用该端口的是哪个服务。'],
}

const validPort = (value) => Number.isInteger(value) && value > 0 && value <= 65535
const actions = {
  NONE: 'Align 未发送停止请求。',
  TERM: '已请求正常停止，未强制结束进程。',
  KILL: '已请求强制停止，结果尚未确认。',
}

function inspectionFailure(action, code, line, port) {
  const stop = action === 'stop'
  if ((!stop && action !== 'discovery') || ![11, 12, 14, 15].includes(code)) return
  const marker =
    typeof line === 'string' &&
    /^OPENCODE_LOCAL_CHECK ([A-Z_]+) ([1-9]\d{0,4}) (NONE|TERM|KILL)(?: (0|[1-9]\d{0,4}))?$/.exec(
      line,
    )
  const [, key, checked, sent, declared] = marker || []
  const expected = key === 'LISTENER_CHANGED' && !stop ? 11 : checks[key]?.[0]
  const valid =
    expected === code &&
    !(stop && ['MANAGED_MISMATCH', 'PORT_BUSY'].includes(key)) &&
    validPort(+checked) &&
    (stop ? +checked === port : sent === 'NONE') &&
    (key === 'PORT_MISMATCH'
      ? (validPort(+declared) || (stop && declared === '0')) && +declared !== +checked
      : declared === undefined)
  const fallback = { 11: 'CHECK_FAILED', 12: 'PERMISSION', 14: 'PROC', 15: 'LISTENER_CHANGED' }
  const kind = valid ? key : fallback[code]
  const actual = valid ? +checked : stop && validPort(port) ? port : undefined
  const target = actual ? '远端端口 ' + actual + ' ' : '远端服务端口'
  let [, description, detail] = checks[kind]
  if (kind === 'PORT_MISMATCH' && declared === '0') {
    description = '{port}上的服务启动时选择了自动分配端口'
    detail = 'Align 仅在启动端口与实际端口一致时才会停止服务。'
  }
  const message = description.replace('{port}', target).replace('{declared}', declared).trimEnd()
  let hint = stop
    ? '请先核对 OpenCode 的端口和运行状态。如需停止，请使用启动它的工具。'
    : '请核对远端 OpenCode 端口，在「高级设置」中手动填写后重试。'
  if (code === 12) hint = '请使用启动该服务的 SSH 账号，并确认该账号有权查看和管理进程。'
  if (['LISTENER_CHANGED', 'PROCESS_CHANGED', 'PORT_REUSED', 'START_TIME'].includes(kind))
    hint = '请等待服务状态稳定，重新连接并核对端口后再操作。'
  if (kind === 'ADDRESS' && !stop) hint = '请确认远端 OpenCode 服务绑定到 127.0.0.1 后再连接。'
  if (kind === 'PORT_BUSY') hint = '请核对正在运行的 OpenCode 服务端口，或等端口释放后重试。'
  if (kind === 'MANAGED_MISMATCH') hint = '请确认远端 OpenCode 已启动，核对实际服务端口后再重试。'
  return {
    reason: (stop ? 'STOP_' : 'DISCOVERY_') + kind,
    message: message + '。' + (stop && valid ? actions[sent] : ''),
    hint,
    detail,
    ...(stop && valid && sent === 'NONE' && { stopUnsent: true }),
    ...(actual && { port: actual }),
  }
}

function stopResult(code) {
  if (code === 0 || code === 10) return
  if (code === 12 || code === 126) throw Error('当前 SSH 用户没有权限管理该服务')
  if (code === 13) throw Error('停止服务超时，请检查远端进程')
  if (code === 14 || code === 127) throw Error('管理服务需要远端 Linux 的 python3 和 /proc 支持')
  if (code === 15) throw Error('端口监听进程已变化，请检查服务状态后重试')
  throw Error('无法确认该端口上的程序是 OpenCode 服务，请先核对服务状态和端口')
}

// Run once on the selected SSH host, before opening a tunnel. No network
// requests, remote files or user settings are needed to find a listener.
// A saved automatic port is scoped to one profile. On a first connection,
// consider only this client's own marked service or the default port.
function discoverScript(saved, start, resume = false, trace = false) {
  return String.raw`${inspection(saved ?? 4096)}
import socket, subprocess
launch = ${JSON.stringify(start)}

def marker(path, number):
    tag = b"OPENCODE_LOCAL_MANAGED_PORT=" + str(number).encode()
    with open(path + "/environ", "rb") as f:
        return tag in f.read().split(b"\0")

def managed_ports():
    candidates = {}
    for entry in os.scandir(proc):
        if not entry.name.isdigit():
            continue
        try:
            if entry.stat().st_uid != uid:
                continue
            number = serve_port(entry.path)
            if number and marker(entry.path, number):
                candidates.setdefault(number, set()).add(int(entry.name))
        except (OSError, SystemExit):
            continue
    return candidates

def managed_owner(pid, number, candidates):
    # A Node/Bun launcher can keep the marker while its child owns the
    # listener. Check the live process chain, never just a matching port.
    for _ in range(8):
        if pid <= 1:
            return False
        path = proc + "/" + str(pid)
        if os.stat(path).st_uid != uid:
            return False
        if pid in candidates:
            return serve_port(path) == number and marker(path, number)
        with open(path + "/status", "rb") as f:
            pid = next((int(line.split()[1]) for line in f if line.startswith(b"PPid:")), 0)
    return False

def running(port, candidates=None):
    found = listener(port, automatic=True)
    if not found or not found[0]:
        return False
    sock, local = found
    pid = owner(sock)
    declared = serve_port(proc + "/" + str(pid))
    if candidates and declared is not None and not managed_owner(pid, port, candidates):
        raise CheckFailed("MANAGED_MISMATCH")
    if listener(port, automatic=True) != found:
        raise CheckFailed("LISTENER_CHANGED")
    if declared is not None and not local:
        raise CheckFailed("ADDRESS")
    if declared is not None and declared not in (0, port):
        raise CheckFailed("PORT_MISMATCH", declared=declared)
    return declared is not None

def free_port(port, strict):
    preferred = 0 if listener(port, automatic=True) else port
    if strict and not preferred:
        raise CheckFailed("PORT_BUSY")
    # A successful IPv4 bind(0) can still select a number used on another
    # address. Retry only the allocation, never the launch.
    for _ in range(8):
        with socket.socket() as sock:
            try:
                sock.bind(("127.0.0.1", preferred))
            except OSError as error:
                if error.errno != errno.EADDRINUSE:
                    raise
            else:
                number = sock.getsockname()[1]
                try:
                    if not listener(number, automatic=True):
                        return number
                except CheckFailed as error:
                    if strict or error.reason not in ("MULTIPLE_LISTENERS", "SOCKET"):
                        raise
        if strict:
            break
        preferred = 0
    raise CheckFailed("PORT_BUSY")

def discover(port, saved, resume):
    problem = None
    def candidate(number, owners=None):
        nonlocal problem
        try:
            if running(number, owners):
                return True
            if owners:
                raise CheckFailed("MANAGED_MISMATCH")
        except CheckFailed as error:
            if error.code == 14:
                raise
            problem = problem or error
        except (OSError, ValueError, IndexError):
            problem = problem or CheckFailed("CHECK_FAILED")
        return False

    if resume and not saved:
        sys.exit(16)
    if saved and candidate(port):
        ${trace ? 'print("OPENCODE_LOCAL_SOURCE saved")' : ''}
        return port
    if not resume or resume == "managed":
        # An ambiguous candidate must not hide a different, independently
        # verified managed service. Never fall through to a launch on doubt.
        candidates = managed_ports()
        if saved and candidates.pop(port, None):
            # The saved listener failed verification above. Its launcher
            # could still be starting up, so do not launch a second copy.
            problem = problem or CheckFailed("MANAGED_MISMATCH")
        marked = [p for p, owners in candidates.items() if candidate(p, owners)]
        if len(marked) > 1:
            sys.exit(17)
        if marked:
            ${trace ? 'print("OPENCODE_LOCAL_SOURCE managed")' : ''}
            return marked.pop()
    if problem:
        raise problem
    if not resume and (not saved or port != 4096) and running(4096):
        ${trace ? 'print("OPENCODE_LOCAL_SOURCE default")' : ''}
        return 4096
    if not launch:
        if resume and listener(port, automatic=True):
            raise CheckFailed("PORT_BUSY")
        sys.exit(16)
    port = free_port(port, bool(resume))
    print("OPENCODE_LOCAL_LAUNCH", port, flush=True)
    child = subprocess.Popen(["sh", "-s"], stdin=subprocess.PIPE,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    child.stdin.write(("port=%d\n" % port + launch).encode())
    child.stdin.close()
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        code = child.poll()
        if code not in (None, 0, 102):
            print("OPENCODE_LOCAL_EXIT", code)
            sys.exit(101 if code == 101 else 18)
        if running(port):
            return str(port) + " started"
        time.sleep(0.25)
    sys.exit(19)

try:
    print("OPENCODE_LOCAL_PORT", discover(port, ${saved ? 'True' : 'False'}, ${resume === 'managed' ? '"managed"' : resume ? 'True' : 'False'}))
except CheckFailed as failure:
    failure.report()
except (OSError, ValueError, IndexError):
    sys.exit(11)
`
}

module.exports = { stopScript, stopResult, discoverScript, inspectionFailure }
