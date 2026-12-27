import { deliveryText } from './consultation.mjs'
import { buildContext, compareRecent, contextReader } from './consultation-context.mjs'

const temporaryPrefix = 'Align · 临时询问 · '
const temporaryPrefixes = [temporaryPrefix, 'OpenCode Local · 临时询问 · ']
const validID = (id) => /^ses_[A-Za-z0-9_-]+$/.test(id)
const clean = (path) => path?.replace(/\/+$/, '') || '/'

export function isTemporary(session) {
  const title = session?.title
  return temporaryPrefixes.some(
    (prefix) => title?.startsWith(prefix) && /^[0-9a-f-]{36}$/.test(title.slice(prefix.length)),
  )
}

export function checkSource(session, id, directory) {
  if (
    !validID(id) ||
    session?.id !== id ||
    !session.directory ||
    clean(session.directory) !== clean(directory) ||
    isTemporary(session) ||
    session.time?.archived
  )
    throw Error('会话已不可用，请重新选择')
  if (session.revert) throw Error('会话存在已撤销的消息，请先确认会话状态')
}

// Read a bounded snapshot. Tool calls, attachments, reasoning, drafts, synthetic
// instructions and unfinished assistant steps never enter either context.
export async function readSnapshot(api, session, signal, question = '') {
  if (!session) throw Error('会话已不可用，请重新选择')
  const { id, directory } = session
  checkSource(session, id, directory)
  const path = '/session/' + id
  const current = await api(path, { signal })
  checkSource(current, id, directory)
  const rows = new Map()
  let cursor
  let limit = 60
  for (let page = 0; page < 4; page++) {
    const query = new URLSearchParams({ limit })
    if (cursor) query.set('before', cursor)
    cursor = null
    const result = await api(path + '/message?' + query, {
      signal,
      onCursor: (next) => (cursor = next),
    })
    for (const { info, parts } of result) {
      if (info?.sessionID !== id || !info.id || !Array.isArray(parts))
        throw Error('无法确认消息所属会话')
      rows.set(info.id, { info, parts })
    }
    if (
      rows.size >= 240 ||
      (!question &&
        rows.size >= 60 &&
        [...rows.values()].some((r) => r.info.role === 'user' && !readRecord(r.parts)))
    )
      break
    if (!cursor) {
      // Older 1.x may only support limit, without before or a cursor.
      if (page || result.length !== limit) break
      limit = 240
    }
  }
  const recent = [...rows.values()].sort(compareRecent).slice(0, 240)
  const last = recent.find(({ info }) => info.role === 'user')?.info
  if (question && recent[0]?.info.role === 'user') {
    // A running prompt can precede the very first assistant event.
    const status = await api('/session/status', { signal })
    if (status[id] && status[id].type !== 'idle')
      while (recent[0]?.info.role === 'user') recent.shift()
  }
  const usable = recent.filter(({ parts }) => !readRecord(parts))
  const select = contextReader(usable, !!question)
  const context = select(question)
  // A file-only turn cannot silently fall back to an unrelated older task.
  const latest = usable.find(({ info }) => info.role === 'user')
  if (!question && latest && !buildContext([latest]).task) context.task = ''
  return {
    ...context,
    select,
    failed: !!recent[0]?.info.error,
    lastUserID: last?.id,
    agent: last?.agent || current.agent,
    model:
      last?.model ||
      (current.model && { providerID: current.model.providerID, modelID: current.model.id }),
    variant: last?.variant || current.model?.variant,
    shared: !!current.share?.url,
  }
}

// A random title distinguishes our own in-flight creates even when SSE wins the
// race with HTTP. Only a verified create response confers cleanup ownership.
const pendingCleanup = new Set()
async function removeTemporary(entry) {
  const { api, id, title, directory } = entry
  const path = '/session/' + id
  const signal = AbortSignal.timeout(10000)
  const current = await api(path, { signal }).catch((e) => {
    if (e.status !== 404) throw e
  })
  if (current) {
    if (
      current.id !== id ||
      current.title !== title ||
      current.directory !== directory ||
      current.parentID
    )
      throw Error('无法确认临时会话归属')
    const children = await api(path + '/children', { signal })
    if (!Array.isArray(children) || children.length) throw Error('临时会话存在子会话')
    if (entry.running) await api(path + '/abort', { method: 'POST', body: {}, signal })
    if ((await api(path, { method: 'DELETE', signal })) !== true) throw Error('临时会话未删除')
  }
  pendingCleanup.delete(entry)
}

export async function retryCleanup(profileID, directory, report, api) {
  for (const entry of pendingCleanup) {
    if (entry.profileID !== profileID || entry.directory !== directory || entry.retrying) continue
    if (api) entry.api = api
    entry.retrying = true
    try {
      await removeTemporary(entry)
    } catch {
      report('临时询问会话清理失败，请检查服务连接后刷新：' + entry.id)
    } finally {
      entry.retrying = false
    }
  }
}

export async function requestTurn({
  api,
  profileID,
  directory,
  knownIDs,
  temporary,
  snapshot,
  prompt,
  agent,
  model,
  variant,
  signal,
  report,
}) {
  signal.throwIfAborted()
  for (const entry of pendingCleanup) {
    if (entry.profileID === profileID && entry.directory === directory)
      throw Error('上次临时会话尚未清理，请刷新项目后重试')
  }
  const title = temporaryPrefix + crypto.randomUUID()
  const permission = [{ permission: '*', pattern: '*', action: 'deny' }]
  // Let create settle on cancellation so that even a late response can be cleaned up.
  const session = await api('/session', {
    method: 'POST',
    body: { title, permission },
    signal: AbortSignal.timeout(15000),
  })
  const id = session?.id
  if (
    !validID(id) ||
    knownIDs.has(id) ||
    session.title !== title ||
    session.directory !== directory ||
    session.parentID
  )
    throw Error('无法确认临时会话归属，已停止询问')
  temporary?.add(id)
  const entry = { api, profileID, directory, id, title }
  try {
    // Keep even an interrupted turn out of the active list on other clients.
    // Check the persisted rules before sending any context.
    signal.throwIfAborted()
    const saved = await api('/session/' + id, {
      method: 'PATCH',
      body: { time: { archived: Date.now() } },
      signal,
    })
    for (const info of [session, saved]) {
      const rule = info?.permission?.[0]
      if (
        info?.id !== id ||
        info.title !== title ||
        info.directory !== directory ||
        info.permission?.length !== 1 ||
        rule?.permission !== '*' ||
        rule.pattern !== '*' ||
        rule.action !== 'deny' ||
        info.share?.url
      )
        throw Error('服务端未确认私有只读权限，已停止询问')
    }
    if (!saved.time?.archived) throw Error('服务端未确认临时会话已归档')
    signal.throwIfAborted()
    // On older 1.x the assistant ID must sort AFTER its parent. This is
    // always the first and only user message in a newly created session.
    const messageID = 'msg_000000000000' + crypto.randomUUID().replaceAll('-', '').slice(-14)
    entry.running = true
    const row = await api('/session/' + id + '/message', {
      method: 'POST',
      signal,
      body: {
        messageID,
        agent,
        model,
        variant,
        tools: { '*': false },
        parts: [
          { type: 'text', text: snapshot.text, synthetic: true },
          { type: 'text', text: prompt },
        ],
      },
    })
    entry.running = false
    return { row, sessionID: id, messageID }
  } finally {
    try {
      await removeTemporary(entry)
    } catch {
      pendingCleanup.add(entry)
      report?.('临时询问会话未清理，恢复连接后将重试：' + id)
    }
  }
}

export function deliveryParts(state, title) {
  const { rounds } = state
  return [
    { type: 'text', text: '请结合本次询问获得的资料继续原任务。若已完成，只需核对是否需要补充。' },
    {
      type: 'text',
      synthetic: true,
      text: deliveryText(state),
      metadata: { localConsultation: { title, rounds } },
    },
  ]
}

export function readRecord(parts) {
  const record = parts.find(
    (p) => p.type === 'text' && p.synthetic && p.metadata?.localConsultation,
  )?.metadata.localConsultation
  if (
    typeof record?.title !== 'string' ||
    !Array.isArray(record.rounds) ||
    !record.rounds.length ||
    !record.rounds.every((r) => typeof r?.question === 'string' && typeof r.answer === 'string')
  )
    return
  return record
}
