'use strict'

const maxServices = 32
const prefix = 'OPENCODE_LOCAL_INSPECTION '
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const validPort = (value) => integer(value, 1, 65535)

// A snapshot is for display only. It cannot authorize a stop, choose a
// connection target, or cause any probes of ports found in the process table.
function inspectionScript(port, timeout, conflictPort) {
  if (port !== undefined && !validPort(port)) throw Error('服务端口无效')
  if (conflictPort !== undefined && !validPort(conflictPort)) throw Error('服务端口无效')
  if (!integer(timeout, 1, 120)) throw Error('检查等待时间无效')
  return String.raw`import http.client, ipaddress, json, os, re, signal, socket, sys, time

proc = "/proc"
target = ${port ?? conflictPort ?? 'None'}
timeout = ${timeout}
uid = os.geteuid()
services = []
partial = False
listeners = {}
selected = []
matched = set()
native = re.compile(r"\.?opencode(?:-linux-(?:x64|arm64)(?:-baseline)?(?:-musl)?)?")

class Deadline(Exception):
    pass

def expired(*args):
    raise Deadline()

def priority(row):
    return (row["port"] is None, row["port"] != target, row["pid"] is None,
            row["port"] or 0, row["pid"] or 0)

def add(pid, owner, runtime, mode, port, loopback, auth):
    global partial
    services.append(dict(pid=pid, owner=owner, runtime=runtime, mode=mode,
                         port=port, loopback=loopback, auth=auth))
    if len(services) > ${maxServices}:
        partial = True
        services.sort(key=priority)
        services.pop()

def addresses():
    global partial
    for table in ("tcp", "tcp6"):
        try:
            f = open(proc + "/net/" + table)
        except OSError:
            if table == "tcp":
                partial = True
            continue
        with f:
            if "local_address" not in f.readline():
                partial = True
                continue
            for index, line in enumerate(f):
                if index >= 8192:
                    partial = True
                    break
                cols = line.split()
                if cols[3] != "0A":
                    continue
                address, number = cols[1].split(":")
                raw = b"".join(int(address[i:i+8], 16).to_bytes(4, sys.byteorder)
                               for i in range(0, len(address), 8))
                ip = ipaddress.ip_address(raw)
                local = (getattr(ip, "ipv4_mapped", None) or ip).is_loopback
                number = int(number, 16)
                inode = int(cols[9])
                owner = "current" if int(cols[7]) == uid else "other"
                if inode > 0:
                    listeners[inode] = (number, local, owner)
                if number == target and len(selected) < ${maxServices}:
                    selected.append((inode, local, owner))
                elif number == target:
                    partial = True

def read(folder, name, limit):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=folder)
    with os.fdopen(fd, "rb") as f:
        if name == "environ" and os.fstat(fd).st_uid != uid:
            raise PermissionError()
        return f.read(limit)

def account(folder):
    ids = re.search(rb"^Uid:\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)$",
                    read(folder, "status", 4096), re.M)
    if not ids:
        return "unknown"
    if any(int(value) != uid for value in ids.groups()):
        return "other"
    return "current" if os.fstat(folder).st_uid == uid else "unknown"

def identify(folder, owner):
    try:
        name = re.sub(r" \(deleted\)$", "", os.path.basename(os.readlink("exe", dir_fd=folder)))
    except OSError:
        name = os.fsdecode(read(folder, "comm", 64)).strip()
    runtime = "native" if native.fullmatch(name) else {"node":"node", "nodejs":"node", "bun":"bun"}.get(name)
    if not runtime:
        return
    # Do not read other accounts' arguments or environment. A visible native
    # process can still be listed without speculating about its launch mode.
    if owner != "current":
        return ("native", "unknown") if runtime == "native" else None
    args = os.fsdecode(read(folder, "cmdline", 8192)).rstrip("\0").split("\0")
    if runtime != "native":
        args = args[1:]
        if runtime == "bun" and args[:1] == ["run"]:
            args = args[1:]
        if not args or not native.fullmatch(os.path.basename(args[0])):
            return
    mode = args[1] if len(args) > 1 and args[1] in ("serve", "web") else "other"
    return runtime, mode

def configured(folder):
    # The descriptor pins the process directory across PID reuse. Recheck
    # all four user IDs immediately before opening the environment.
    if account(folder) != "current":
        return None
    raw = read(folder, "environ", 131073)
    if len(raw) > 131072:
        raise ValueError()
    return any(item.startswith(b"OPENCODE_SERVER_PASSWORD=") and item.split(b"=", 1)[1]
               for item in raw.split(b"\0"))

def inspect_process(pid, folder):
    global partial
    owner = account(folder)
    identity = identify(folder, owner)
    if not identity:
        return
    runtime, mode = identity
    auth = None
    if owner == "current":
        try:
            auth = configured(folder)
        except (OSError, ValueError):
            partial = True
    found = False
    try:
        directory = os.open("fd", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=folder)
        try:
            with os.scandir(directory) as entries:
                seen = set()
                for index, entry in enumerate(entries):
                    if index >= 4096:
                        partial = True
                        break
                    try:
                        link = os.readlink(entry.name, dir_fd=directory)
                    except FileNotFoundError:
                        continue
                    match = re.fullmatch(r"socket:\[(\d+)\]", link)
                    if not match:
                        continue
                    inode = int(match[1])
                    if inode in seen or inode not in listeners:
                        continue
                    seen.add(inode)
                    matched.add(inode)
                    found = True
                    number, local, _ = listeners[inode]
                    add(pid, owner, runtime, mode, number, local, auth)
        finally:
            os.close(directory)
    except (OSError, TypeError):
        # Older Python releases lack directory descriptor support in scandir.
        partial = True
    if not found:
        add(pid, owner, runtime, mode, None, None, auth)

signal.signal(signal.SIGALRM, expired)
signal.alarm(3)
try:
    addresses()
    with os.scandir(proc) as entries:
        for entry in entries:
            if not entry.name.isdigit():
                continue
            try:
                folder = os.open(entry.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                try:
                    inspect_process(int(entry.name), folder)
                finally:
                    os.close(folder)
            except (FileNotFoundError, ProcessLookupError):
                continue
            except (OSError, ValueError):
                partial = True
except (Deadline, OSError, ValueError, IndexError):
    partial = True
finally:
    signal.alarm(0)
for inode, local, owner in selected:
    if inode not in matched:
        add(None, owner, "unknown", "unknown", target, local, None)
services.sort(key=priority)

def probe():
    start = time.monotonic()
    result = dict(port=target, status=None, scheme=None, version=None, healthy=None, error=None)
    client = http.client.HTTPConnection("127.0.0.1", target, timeout=timeout)
    signal.alarm(timeout)
    try:
        client.request("GET", "/global/health", headers={"Connection": "close"})
        response = client.getresponse()
        if not 100 <= response.status <= 599:
            raise ValueError()
        result["status"] = response.status
        header = response.getheader("WWW-Authenticate", "").split(None, 1)
        if header:
            schemes = {"basic": "Basic", "bearer": "Bearer", "digest": "Digest"}
            result["scheme"] = schemes.get(header[0].lower(), "Other")
        if response.status == 200:
            raw = response.read(16385)
            if len(raw) > 16384:
                raise ValueError()
            data = json.loads(raw)
            if not isinstance(data, dict) or not isinstance(data.get("healthy"), bool):
                raise ValueError()
            result["healthy"] = data["healthy"]
            version = data.get("version")
            match = isinstance(version, str) and re.fullmatch(
                r"v?([0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6})(?:[-+][a-zA-Z0-9._+-]{1,64})?", version)
            if not match:
                raise ValueError()
            result["version"] = match[1]
    except (Deadline, socket.timeout, TimeoutError):
        result["error"] = "timeout"
    except ConnectionRefusedError:
        result["error"] = "refused"
    except (ConnectionError, http.client.IncompleteRead):
        result["error"] = "reset"
    except (http.client.HTTPException, ValueError, RecursionError):
        result["error"] = "protocol"
    except OSError:
        result["error"] = "network"
    finally:
        signal.alarm(0)
        client.close()
    result["durationMs"] = min(121000, round((time.monotonic() - start) * 1000))
    return result

health = ${port === undefined ? 'None' : 'probe()'}
print("${prefix}" + json.dumps(dict(services=services, health=health, partial=partial), separators=(",", ":")))
`
}

function invalid() {
  throw Error('远端检查结果无效，请确认远端 Python 3 和系统环境。')
}

function service(row, target) {
  if (!row || typeof row !== 'object') invalid()
  const { pid, owner, runtime, mode, port, loopback, auth } = row
  if (
    !(pid === null || integer(pid, 1, 4194304)) ||
    !['current', 'other', 'unknown'].includes(owner) ||
    !['native', 'node', 'bun', 'unknown'].includes(runtime) ||
    !['serve', 'web', 'other', 'unknown'].includes(mode) ||
    !(port === null ? loopback === null : validPort(port) && typeof loopback === 'boolean') ||
    !(auth === null || (owner === 'current' && pid && typeof auth === 'boolean')) ||
    (pid === null && (!port || port !== target || mode !== 'unknown' || runtime !== 'unknown'))
  )
    invalid()
  return { pid, owner, runtime, mode, port, loopback, auth }
}

function observation(row) {
  if (row === null) return null
  if (!row || typeof row !== 'object') invalid()
  const { port, status, scheme, version, healthy, durationMs, error } = row
  if (
    !validPort(port) ||
    !(status === null || integer(status, 100, 599)) ||
    ![null, 'Basic', 'Bearer', 'Digest', 'Other'].includes(scheme) ||
    !(
      version === null ||
      (typeof version === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version))
    ) ||
    !(healthy === null || typeof healthy === 'boolean') ||
    !integer(durationMs, 0, 121000) ||
    ![null, 'timeout', 'refused', 'reset', 'protocol', 'network'].includes(error) ||
    (status === null && (!error || scheme !== null)) ||
    (status === 200 && !error && (version === null || healthy === null)) ||
    (status !== 200 && (version !== null || healthy !== null))
  )
    invalid()
  return { port, status, scheme, version, healthy, durationMs, error }
}

function parseInspection(output, conflictPort) {
  if (typeof output !== 'string' || Buffer.byteLength(output) > 16384) invalid()
  const lines = output.split(/\r?\n/).filter((line) => line.startsWith(prefix))
  if (lines.length !== 1) invalid()
  let data
  try {
    data = JSON.parse(lines[0].slice(prefix.length))
  } catch {
    invalid()
  }
  if (
    typeof data?.partial !== 'boolean' ||
    !Array.isArray(data.services) ||
    data.services.length > maxServices
  )
    invalid()
  const health = observation(data.health)
  return {
    partial: data.partial,
    services: data.services.map((row) => service(row, health?.port ?? conflictPort)),
    health,
  }
}

module.exports = { inspectionScript, parseInspection }
