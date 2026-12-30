'use strict'

const http = require('node:http')
const { isDeepStrictEqual } = require('node:util')
const { inspectionScript, parseInspection } = require('./diagnostic-inspection.cjs')

// No profile fields in shell input. The account name is compared locally with
// OpenSSH's resolved user and is never returned to the renderer.
const loginCheck = `python=0
opencode=0
password=0
username=0
command -v python3 >/dev/null 2>&1 && python=1
command -v opencode >/dev/null 2>&1 && opencode=1
[ -n "$OPENCODE_SERVER_PASSWORD" ] && password=1
[ -n "$OPENCODE_SERVER_USERNAME" ] && username=1
printf 'OPENCODE_LOCAL_LOGIN %s %s %s %s %s\\n' "$python" "$opencode" "$password" "$username" "$(id -un)"
`

// Collect the same config used for the real -N -L command. Compare values,
// never export them. The second -G invocation does not log in.
function configCollector() {
  const result = { identity: [], proxy: [] }
  function onOutput(line) {
    const match =
      /^(user|hostname|port|identityfile|identityagent|certificatefile|identitiesonly|proxyjump|proxycommand)\s+(.+)$/i.exec(
        line,
      )
    if (!match) return
    const key = match[1].toLowerCase()
    const value = match[2].trim()
    if (key === 'port') {
      if (/^\d{1,5}$/.test(value) && +value > 0 && +value <= 65535) result.port = +value
    } else if (key === 'user' || key === 'hostname') result[key] = value
    else if (key.startsWith('proxy')) {
      if (value !== 'none') result.proxy.push(line)
    } else result.identity.push(line)
  }
  return { result, onOutput }
}
const same = (a, b) => (a === undefined || b === undefined ? undefined : a === b)

// Stop after headers. Never read or forward workspace events.
function eventHandshake({ origin, headers }, signal, timeout) {
  return new Promise((resolve) => {
    const deadline = AbortSignal.timeout(timeout)
    const request = http.get(
      origin + '/global/event',
      {
        agent: false,
        headers: { ...headers, accept: 'text/event-stream' },
        signal: AbortSignal.any([signal, deadline]),
      },
      (res) => {
        const status = res.statusCode
        const eventStream = /^text\/event-stream\b/i.test(res.headers?.['content-type'] || '')
        const reason =
          status === 200
            ? eventStream
              ? undefined
              : 'RESPONSE_TYPE'
            : [404, 405, 501].includes(status)
              ? 'EVENTS_UNSUPPORTED'
              : 'HTTP_' + status
        resolve({ status, reason })
        res.destroy()
      },
    )
    request.on('error', () => resolve({ reason: deadline.aborted ? 'ETIMEDOUT' : 'NETWORK_ERROR' }))
  })
}

async function diagnoseSession(session, trace, tools) {
  const { profile, signal } = session
  const seconds = session.wait()
  const config = configCollector()
  const current = config.result
  const step = async (stage, action, fields) => {
    session.stage = stage
    return trace(
      stage,
      async (row) => {
        signal.throwIfAborted()
        try {
          await action(row)
        } catch (error) {
          throw signal.reason || error
        }
      },
      fields,
    )
  }
  async function read(command, input, extra = 0) {
    const lines = []
    const proc = tools.ssh(session, ['-o', 'ClearAllForwardings=yes'], command, {
      outputLimit: 32768,
      onOutput: (line) => {
        if (line.startsWith('OPENCODE_LOCAL_')) lines.push(line)
      },
    })
    proc.child.stdin.end(input)
    const { code, diagnostic } = await tools.within(
      session,
      proc.closed,
      (seconds + 10 + extra) * 1000,
      '读取远端信息',
    )
    if (diagnostic) throw diagnostic
    if (code !== 0)
      throw tools.fail(
        code === 255 ? 'SSH_EXIT' : 'INSPECTION_UNAVAILABLE',
        '未能读取远端信息。',
        session.stage,
        code,
      )
    return lines
  }

  const checked = await step('config', async (row) => {
    await tools.checkForwards(session, { onOutput: config.onOutput })
    row.port = current.port
    row.proxy = current.proxy.length > 0
    if (profile.user) row.userMatches = same(profile.user, current.user)
  })
  if (signal.aborted || checked?.state !== 'ok') return

  if (profile.user) {
    await step('compare', async (row) => {
      const defaults = configCollector()
      // Never send the alternative user to a remote host.
      try {
        await tools.checkForwards(session, { user: '', onOutput: defaults.onOutput })
      } catch (error) {
        row.state = 'warning'
        row.reason = error.reason || 'SSH_CONFIG'
        if (!defaults.result.user) return
      }
      const base = defaults.result
      Object.assign(row, {
        sameUser: same(current.user, base.user),
        sameHost: same(current.hostname, base.hostname),
        samePort: same(current.port, base.port),
        port: base.port,
        sameIdentity: isDeepStrictEqual(current.identity, base.identity),
        sameProxy: isDeepStrictEqual(current.proxy, base.proxy),
      })
    })
  }
  if (signal.aborted) return
  const login = await step('login', async (row) => {
    let lines
    try {
      lines = await read('sh -s', loginCheck)
    } catch (error) {
      // An account can permit TCP forwarding but deny shell commands.
      if (!['SSH_EXIT', 'INSPECTION_UNAVAILABLE'].includes(error.reason)) throw error
      row.exitCode = error.exitCode
    }
    const identity = lines
      ?.map((line) => /^OPENCODE_LOCAL_LOGIN ([01]) ([01]) ([01]) ([01]) (.{1,256})$/.exec(line))
      .find(Boolean)
    if (!identity) {
      row.state = 'warning'
      row.reason = 'INSPECTION_UNAVAILABLE'
      return
    }
    row.python = identity[1] === '1'
    row.opencode = identity[2] === '1'
    row.auth = identity[3] === '1'
    row.usernameSet = identity[4] === '1'
    row.userMatches = same(identity[5], current.user)
  })
  if (signal.aborted || login?.state === 'error') return

  let port, target
  const selected = await step('discovery', async (row) => {
    const service = await tools.selectService(session, true)
    port = row.port = service.port
    row.source = service.source
  })
  if (signal.aborted) return
  if (selected?.state === 'ok') {
    await step(
      'tunnel',
      async (row) => {
        target = await tools.forward(session, port)
        row.localPort = target.localPort
      },
      { port },
    )
  } else await trace('tunnel', null)

  let healthy = false
  if (target && !signal.aborted) {
    const attempts = profile.resume ? 1 : 2
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const health = await step(
        'health',
        async (row) => {
          try {
            const version = await tools.probe(
              target.origin,
              target.headers,
              signal,
              seconds * 1000,
              row,
            )
            if (!version) throw tools.resetError(session.refusals > 0)
            healthy = true
          } catch (error) {
            if (error.reason !== 'HEALTH_TIMEOUT' || attempt === attempts || signal.aborted)
              throw error
            row.reason = error.reason
            row.state = 'warning'
          }
        },
        { port, attempt },
      )
      if (health?.state !== 'warning' || signal.aborted) break
    }
  } else await trace('health', null)
  if (healthy && !signal.aborted) {
    await step('events', async (row) => {
      Object.assign(row, await eventHandshake(target, signal, seconds * 1000))
      if (row.reason) row.state = 'warning'
    })
  } else await trace('events', null)

  if (signal.aborted) return
  if (login?.python === false) {
    await trace('inspect', null, { reason: 'INSPECTION_UNAVAILABLE' })
    return
  }
  await step('inspect', async (row) => {
    try {
      // A rejected candidate can explain a collision but is never a probe target.
      const conflictPort = !port ? selected?.port : undefined
      const lines = await read(
        'python3 -I -',
        inspectionScript(port, seconds, conflictPort),
        seconds,
      )
      const info = parseInspection(lines.join('\n'), conflictPort)
      if (info.health && info.health.port !== port) throw Error()
      Object.assign(row, info)
      if (
        info.partial ||
        info.health?.error ||
        (info.health && (info.health.status !== 200 || info.health.healthy !== true))
      )
        row.state = 'warning'
    } catch (error) {
      if (signal.aborted) throw error
      row.state = 'warning'
      row.reason = error.reason || 'INSPECTION_UNAVAILABLE'
      row.exitCode = error.exitCode
    }
  })
}

module.exports = { diagnoseSession }
