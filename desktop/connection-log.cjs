'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { isSafeRequest } = require('./gateway-diagnostics.cjs')

const limit = 300
const validPort = (value) => Number.isInteger(value) && value > 0 && value <= 65535
const validText = (s) =>
  typeof s === 'string' && s.length > 0 && s.length <= 256 && !/[\r\n]/.test(s)

// Only fixed messages from the connection manager and transport classifiers
// reach this API. Never serialize a profile, an Error, or a request object.
function entry({
  at,
  id,
  stage,
  message,
  reason,
  port,
  sshPort,
  count,
  request,
  status,
  scheme,
  durationMs,
  detail,
  hint,
  exitCode,
}) {
  if (
    !Number.isSafeInteger(at) ||
    at < 0 ||
    at > 8640000000000000 ||
    typeof id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
    typeof stage !== 'string' ||
    !/^[a-z]{1,20}$/.test(stage) ||
    !validText(message)
  )
    return
  return {
    at,
    id,
    stage,
    message,
    ...(typeof reason === 'string' && /^[A-Z0-9_]{1,64}$/.test(reason) && { reason }),
    ...(validPort(port) && { port }),
    ...(validPort(sshPort) && { sshPort }),
    ...(isSafeRequest(request) && { request }),
    ...(Number.isInteger(status) && status >= 100 && status < 600 && { status }),
    ...(['Basic', 'Bearer', 'Digest', 'Other'].includes(scheme) && { scheme }),
    ...(Number.isSafeInteger(durationMs) && durationMs >= 0 && { durationMs }),
    ...(validText(detail) && { detail }),
    ...(validText(hint) && { hint }),
    ...(Number.isInteger(exitCode) && exitCode > 0 && exitCode <= 255 && { exitCode }),
    ...(Number.isSafeInteger(count) && count > 1 && { count }),
  }
}

function createConnectionLog(dir, changed = () => {}) {
  const file = path.join(dir, 'connection-log.json')
  let entries = [],
    warning = '',
    timer
  try {
    if (fs.statSync(file).size > 1024 * 1024) throw Error()
    entries = JSON.parse(fs.readFileSync(file, 'utf8')).slice(-limit).map(entry).filter(Boolean)
  } catch (error) {
    if (error.code !== 'ENOENT') warning = '无法读取以前的连接日志'
  }

  // Coalesce bursts of stage changes and failed requests. A read-only profile
  // or a full disk must not interrupt the connection or the in-memory log.
  function save() {
    clearTimeout(timer)
    timer = null
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(file + '.tmp', JSON.stringify(entries, null, 2), { mode: 0o600 })
      fs.renameSync(file + '.tmp', file)
      warning = ''
    } catch {
      warning = '无法写入连接日志，变更仅在本次运行中有效'
    }
    changed()
  }
  function record(event) {
    const item = entry({ ...event, at: Date.now() })
    if (!item) return
    const last = entries.at(-1)
    if (
      item.reason &&
      last?.reason === item.reason &&
      last.id === item.id &&
      last.stage === item.stage &&
      last.message === item.message &&
      last.request === item.request &&
      last.status === item.status &&
      last.scheme === item.scheme &&
      last.detail === item.detail &&
      last.hint === item.hint &&
      last.exitCode === item.exitCode &&
      last.port === item.port &&
      last.sshPort === item.sshPort &&
      item.at - last.at < 10000
    ) {
      last.at = item.at
      if (item.durationMs !== undefined) last.durationMs = item.durationMs
      else delete last.durationMs
      last.count = (last.count || 1) + 1
    } else {
      entries.push(item)
      if (entries.length > limit) entries.shift()
    }
    timer ??= setTimeout(save, 150)
    return entries.at(-1)
  }
  function clear(id) {
    entries = id === undefined ? [] : entries.filter((item) => item.id !== id)
    save()
  }
  return { record, read: () => ({ entries, warning }), clear, flush: () => timer && save() }
}

module.exports = { createConnectionLog }
