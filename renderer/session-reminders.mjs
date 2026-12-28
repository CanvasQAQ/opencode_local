import { replyPermission } from './permission-reply.mjs'

// SSE and HTTP may serialize identical request fields in different orders.
function fingerprint(item) {
  return JSON.stringify(item, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  )
}

// Observe the reduced state on the event path. A minimized window may not
// paint a frame between busy and idle (or paint one at all).
export function sessionReminders(d, { desktop, open, current, draft, approval, host }) {
  const running = new Set()
  const notices = new Map()
  const active = new Map()

  function seen(id) {
    const notice = notices.get(id)
    if (!notice?.token) return
    active.delete(notice.token)
    void desktop.remind(notice.token, null)
    delete notice.token
  }

  function show(id, notice, kind) {
    const token = crypto.randomUUID()
    active.set(token, id)
    notice.token = token
    const other = current() !== id
    if (other) notice.deliveredAway = true
    void desktop.remind(token, kind, other, notice.item?.permission)
  }

  function leave(id) {
    const notice = notices.get(id)
    if (!notice?.item || !notice.fired || notice.deliveredAway || current() === id) return
    // The system suppressed a pending card in the focused conversation.
    // Leaving it should make that request visible at most once elsewhere.
    seen(id)
    clearTimeout(notice.timer)
    notice.timer = setTimeout(() => {
      if (current() !== id) notice.notify()
    }, 750)
  }

  const off = desktop.onReminder(async (token, mode) => {
    const id = active.get(token)
    const notice = notices.get(id)
    if (!notice || notice.token !== token) return
    seen(id)
    if (!mode) return open(id)
    const item = notice.item
    if (!item?.permission || !['once', 'reject'].includes(mode)) return
    try {
      // A notification may outlive the request, project, or connection.
      const pending = await host.api('/permission', { signal: AbortSignal.timeout(10000) })
      if (notices.get(id) !== notice) return
      const local = d.permission[id]?.[0]
      const remote = pending.find((p) => p.sessionID === id && p.id === item.id)
      const expected = fingerprint(item)
      if (fingerprint(local) !== expected || fingerprint(remote) !== expected)
        throw Error('审批请求已变化')
      await replyPermission(host, local, mode)
    } catch {
      if (notices.get(id) !== notice) return
      await host.reconcile()
      if (notices.get(id) === notice) {
        show(id, notice, 'review')
        if (current() === id) host.report('审批未能确认，请核对请求后重试')
      }
    }
  })

  function cancel(id) {
    const notice = notices.get(id)
    if (!notice) return
    clearTimeout(notice.timer)
    seen(id)
    notices.delete(id)
  }

  function stop(id) {
    running.delete(id)
    cancel(id)
  }

  // CLI completions are delivered by the process controller, not the
  // OpenCode session snapshot. Reuse the same notification and click routing.
  function completeLocal(id) {
    stop(id)
    const notice = { local: true }
    notices.set(id, notice)
    notice.timer = setTimeout(() => show(id, notice, 'finished'), 500)
  }

  function check(session) {
    const id = session.id
    if (session.time?.archived) return stop(id)
    const status = d.session_status[id]?.type
    const busy = status === 'busy' || status === 'retry'
    const wasRunning = running.has(id)
    const resumed = d.interrupted?.has(id) && id !== current()
    if (busy && !draft(id)?.stopping) running.add(id)
    else if (status === 'idle') running.delete(id)

    // Match the first actionable card in the conversation.
    const item = d.permission[id]?.[0] || d.question[id]?.[0]
    const previous = notices.get(id)
    if (previous && (item ? previous.item?.id === item.id : !previous.item && !busy)) return
    cancel(id)
    if (!item && ((!wasRunning && !resumed) || status !== 'idle' || draft(id)?.stopping)) return
    const kind = !item
      ? resumed
        ? 'updated'
        : 'finished'
      : !item.questions
        ? 'permission'
        : item.questions.some((q) => q.options?.length)
          ? 'decision'
          : 'question'
    const notice = { item }
    notices.set(id, notice)
    // Allow fast automatic approvals and the next queued prompt to settle.
    function notify() {
      const target = d.session.find((s) => s.id === id)
      if (!target || target.time?.archived) return stop(id)
      if (kind === 'permission') {
        const attempt = approval(item)
        if (attempt?.done) return
        if (attempt?.posting) {
          notice.timer = setTimeout(notify, 750)
          return
        }
      }
      if (!item && ((target.parentID && current() !== id) || d.awaitingStatus.has(id))) return
      notice.fired = true
      show(id, notice, kind)
    }
    notice.notify = notify
    notice.timer = setTimeout(notify, item ? 750 : 500)
  }

  function event({ type, properties: p }) {
    if (!p) return
    if (type === 'message.updated' && p.info?.role === 'assistant' && p.info.error)
      return stop(p.info.sessionID)
    if (type === 'session.error') return stop(p.sessionID)
    if (
      ![
        'session.status',
        'session.idle',
        'session.deleted',
        'session.updated',
        'session.created',
        'permission.asked',
        'permission.replied',
        'question.asked',
        'question.replied',
        'question.rejected',
      ].includes(type)
    )
      return
    const id = p.sessionID || p.info?.id
    const session = d.session.find((s) => s.id === id)
    if (session) check(session)
    else stop(id)
  }

  function snapshot() {
    const known = new Set(d.session.map((s) => s.id))
    for (const id of [...running, ...notices.keys()])
      if (!known.has(id) && !notices.get(id)?.local) stop(id)
    for (const session of d.session) check(session)
  }

  function dispose() {
    off()
    for (const id of notices.keys()) cancel(id)
    running.clear()
  }
  return { event, snapshot, completeLocal, stop, seen, leave, dispose }
}
