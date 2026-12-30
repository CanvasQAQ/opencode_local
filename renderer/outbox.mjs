import { defaultsFor, post } from './api.mjs'
import { promptSettings, referenceHint } from './sessions.mjs'
import { exceedsImageLimit } from './image-limits.mjs'
export function draftOf(drafts, key) {
  return (drafts[key] ??= {
    text: '',
    files: [],
    agent: '',
    model: '',
    variant: '',
    queue: [],
    paused: false,
    sending: false,
    stopping: false,
  })
}
export function hasUnsentWork(draft) {
  return (
    draft.sending ||
    draft.text ||
    draft.queue.length ||
    draft.files.length ||
    (draft.consultation && draft.consultation.phase !== 'done')
  )
}

// A queued job belongs to its original project and session. Selection is
// deliberately not part of the delivery condition. Re-check at dispatch.
export function createOutbox(project) {
  const { d, host, directory, update } = project
  const { drafts } = host
  const prefix = directory + '\0'
  const queuedIDs = new Set()
  const timers = new Map()
  function pause(id) {
    for (const key of queuedIDs) {
      if (id && key !== id) continue
      const draft = drafts[prefix + key]
      if (draft?.queue.length) {
        draft.paused = true
        draft.interrupting = undefined
      }
      clearTimeout(timers.get(key))
      timers.delete(key)
    }
  }
  function idle(id) {
    return (
      !host.operation &&
      project.canSend(id) &&
      d.live &&
      !d.awaitingStatus.has(id) &&
      d.session_status[id]?.type === 'idle' &&
      !d.permission[id]?.length &&
      !d.question[id]?.length &&
      d.session.some((s) => s.id === id && !s.time?.archived)
    )
  }
  function eligible(id, draft) {
    return !draft.sending && !draft.stopping && !draft.paused && idle(id)
  }
  function check() {
    for (const id of queuedIDs) {
      const draft = drafts[prefix + id]
      const job = draft?.queue[0]
      if (!job && !draft?.sending) queuedIDs.delete(id)
      if (!job || !eligible(id, draft)) {
        clearTimeout(timers.get(id))
        timers.delete(id)
        continue
      }
      if (timers.has(id)) continue
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id)
          if (draft.queue[0] === job && eligible(id, draft)) void submit(id, { queued: job })
          else check()
        }, 300),
      )
    }
  }
  async function stop(id, next) {
    const draft = drafts[prefix + id]
    if (!draft || draft.stopping || project.current() !== id || !project.online) return
    const api = project.api
    draft.stopping = true
    draft.interrupting = next
    if (!next) pause(id)
    d.reminders?.stop(id)
    update()
    try {
      const stopped = await api('/session/' + encodeURIComponent(id) + '/abort', {
        method: 'POST',
        body: {},
        signal: AbortSignal.timeout(20000),
      })
      if (api !== project.api || !project.online) return
      if (stopped !== true) throw Error('未能确认当前任务已停止')
      d.awaitingStatus.delete(id)
      // A 200 from /abort alone doesn't establish that this session is idle.
      // Hold the queue lock through the status read, including any SSE updates.
      const previous = d.session_status
      await project.reconcile(!next)
      if (!next || draft.interrupting !== next) return
      if (
        api !== project.api ||
        project.current() !== id ||
        previous === d.session_status ||
        !idle(id)
      )
        throw Error('无法确认原会话已空闲，消息已保留在队列中')
      draft.stopping = false
      draft.interrupting = undefined
      return submit(id, { queued: next, interrupt: true, afterStop: true })
    } catch (error) {
      if (project.online && api === project.api) project.report(error.message, id)
    } finally {
      if (draft.stopping) {
        pause(id)
        draft.stopping = false
        draft.interrupting = undefined
        update()
      }
    }
  }
  async function submit(id, { enqueue, queued, custom, receipt, interrupt, afterStop } = {}) {
    const draft = draftOf(drafts, prefix + id)
    const api = project.api
    const serverPort = host.profile.port
    const report = (message) => project.report(message, id)
    const valid = () => !project.closed && project.api === api && project.online
    const busy =
      id && (d.awaitingStatus.has(id) || ['busy', 'retry'].includes(d.session_status[id]?.type))
    if (!valid() || host.operation || draft.sending || draft.stopping) return
    const position = queued ? draft.queue.indexOf(queued) : -1
    if (queued && position < 0) return
    if (!project.canSend(id)) return report('正在恢复会话和服务设置，草稿已保留')
    if (interrupt && (project.current() !== id || !d.live || d.awaitingStatus.has(id)))
      return report('正在确认当前任务状态，请稍后再试')
    if (queued && !busy && !idle(id)) return report('请先处理当前会话的待办请求')
    if (receipt && (!id || project.current() !== id || !d.live)) return
    const job = queued ||
      custom || {
        text: receipt ? '' : draft.text.trim(),
        files: receipt ? [] : draft.files,
        agent: draft.agent,
        model: draft.model,
        variant: draft.variant,
      }
    if (!receipt && !job.text && !job.files.length) return
    const cmd = job.text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/)
    const limit = exceedsImageLimit(d, job, cmd?.[1], () => defaultsFor(d, id, job.agent).model)
    if (limit) {
      if (queued) {
        draft.paused = true
        update()
      }
      return report('当前模型每次最多发送 ' + limit + ' 张图片，请减少图片或分批发送。')
    }
    if (!queued && ((enqueue && (busy || draft.queue.length)) || (interrupt && busy))) {
      draft.queue.push(job)
      queuedIDs.add(id)
      if (!d.live || d.session_status[id]?.type === 'retry') draft.paused = true
      if (!custom) {
        draft.text = ''
        project.disk.draft(id, '')
        draft.files = []
      }
      if (!interrupt) return update()
    }
    if (interrupt && busy) return stop(id, job)
    if (queued) {
      if (busy || (!interrupt && (position !== 0 || draft.paused))) return
      draft.queue.splice(position, 1)
      if (!draft.queue.length) draft.paused = false
    }
    draft.sending = true
    update()
    report('')
    let target = id
    let accepted = false
    function accept() {
      if (accepted) return
      accepted = true
      draft.sending = false
      if (
        !receipt &&
        !queued &&
        !custom &&
        draft.text.trim() === job.text &&
        draft.files === job.files
      ) {
        draft.text = ''
        project.disk.draft(target, '')
        draft.files = []
      }
    }
    // /command can keep its HTTP request open for the entire run.
    const pending = { afterStop, started: cmd ? accept : undefined }
    try {
      if (!target) {
        const created = await post(api, '/session', {})
        if (!valid()) return
        target = created.id
        project.history?.liveSession(target)
        if (!d.session.some((s) => s.id === target)) {
          d.session.push(created)
          d.session.sort((a, b) => (a.id < b.id ? -1 : 1))
        }
        drafts[prefix + target] = draft
        delete drafts[prefix]
        project.disk.draft(target, draft.text)
        project.disk.draft('', '')
        project.disk.retain(true)
        if (host.selected(directory) === '') host.setSession(directory, target)
        host.desk.touch(project, target)
        // The user may have started a service check during POST /session.
        if (host.operation) return
      }
      const body = promptSettings(d.models, job)
      if (cmd && job.model) body.model = job.model
      if (receipt) body.parts = receipt
      else if (cmd)
        Object.assign(body, {
          command: cmd[1],
          arguments: cmd[2] || '',
          parts: job.files,
        })
      else {
        body.parts = [...(job.text ? [{ type: 'text', text: job.text }] : []), ...job.files]
        const hint = referenceHint(job.text, d.session, target, serverPort)
        if (hint) body.parts.push(hint)
      }
      // Busy sessions accept follow-ups on the same endpoint, without an abort.
      // Hold local queue delivery until the next status event or a fresh status read.
      d.awaitingStatus.set(target, pending)
      project.track()
      update()
      await api('/session/' + target + (cmd ? '/command' : '/prompt_async'), {
        method: 'POST',
        body,
        signal: receipt ? AbortSignal.timeout(20000) : undefined,
      })
      accept()
      if (d.awaitingStatus.get(target) === pending) {
        setTimeout(async () => {
          if (!valid() || d.awaitingStatus.get(target) !== pending) return
          const previous = d.session_status
          await project.reconcile(false)
          if (d.awaitingStatus.get(target) !== pending) return
          if (d.session_status === previous) pause(target)
          d.awaitingStatus.delete(target)
          project.track()
          update()
        }, 650)
      }
      return true
    } catch (e) {
      if (queued && !accepted) draft.queue.splice(position, 0, queued)
      draft.paused = draft.queue.length > 0
      if (d.awaitingStatus.get(target) === pending) d.awaitingStatus.delete(target)
      project.track()
      if (valid())
        project.report(
          e.hint ? e.message : e.message + '。请先核对会话记录，再决定是否重试。',
          target,
        )
    } finally {
      if (!accepted) draft.sending = false
      update()
    }
  }

  return { submit, stop, pause, check }
}
