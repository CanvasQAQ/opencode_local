'use strict'

const { SshConnection, ConnectionError } = require('./ssh.cjs')
const { buildReport } = require('./diagnostic-report.cjs')

// One independent transport per run. The raw form and SSH config never become
// part of a report, a saved connection, or a workspace's retry state.
function createConnectionTests({
  store,
  appVersion,
  log,
  diagnosticProfile = (_id, connection) => connection,
  createSSH = (timeout) => new SshConnection({ connectionTimeout: () => timeout }),
}) {
  let active
  async function cancel(id) {
    if (active && id === active.id) {
      active.input.cancelled = true
      active.stopping ??= active.ssh.disconnect()
      await active.stopping
    }
  }

  async function run({ id, form, logID }, progress = () => {}) {
    if (!Number.isSafeInteger(id) || id < 1 || !form || typeof form !== 'object')
      return { error: '无效的排障请求' }
    if (active) return { error: '另一次排障尚未结束，请稍后重试' }
    const input = {
      startedAt: Date.now(),
      appVersion,
      platform: process.platform,
      timeout: store.connectionTimeout(),
      steps: [],
      finished: false,
      cancelled: false,
    }
    const start = performance.now()
    const ssh = createSSH(input.timeout)
    active = { id, input, ssh }
    function publish() {
      if (!input.cancelled) progress(buildReport(input))
    }
    async function trace(stage, action, fields = {}) {
      if (input.cancelled && stage !== 'cleanup') return
      const now = performance.now()
      const step = { stage, offsetMs: Math.round(now - start), state: 'running', ...fields }
      input.steps.push(step)
      if (!action) {
        step.state = 'skipped'
        publish()
        return step
      }
      publish()
      try {
        await action(step)
        if (step.state === 'running') step.state = 'ok'
      } catch (error) {
        step.state = 'error'
        if (error instanceof ConnectionError) {
          step.reason = error.reason
          step.exitCode = error.exitCode
          if (error.port) step.port = error.port
        } else step.reason = 'TEST_FAILED'
      }
      if (input.cancelled && stage !== 'cleanup') step.state = 'cancelled'
      step.durationMs = Math.round(performance.now() - now)
      publish()
      return step
    }
    try {
      const prepared = store.prepare(form)
      const connection = diagnosticProfile(prepared.profile.id, prepared.connection)
      const previous = store
        .read()
        .profiles.find(
          (p) =>
            p.id === form.id &&
            p.host === connection.host &&
            Number(p.sshPort || 0) === Number(connection.sshPort || 0),
        )
      const sameTarget =
        previous && (previous.user || '') === connection.user && previous.port === connection.port
      const historyID = logID || (sameTarget && previous.id)
      if (log && historyID) {
        const entries = log.read().entries.filter((entry) => entry.id === historyID)
        const first = entries.findLastIndex(
          (entry) =>
            entry.stage === 'connection' && !entry.reason && entry.message.startsWith('开始连接'),
        )
        input.recent = entries.slice(Math.max(0, first, entries.length - 16))
      }
      Object.assign(input, {
        userSet: !!connection.user,
        sshPort: connection.sshPort,
        autoPort: connection.autoPort,
        resume: connection.resume,
        port: connection.port,
        startService: connection.startService,
        prefixSet: !!connection.prefix,
        previousPort: previous?.port,
        previousUserChanged: previous && (previous.user || '') !== connection.user,
      })
      await ssh.diagnose(connection, trace)
    } catch (error) {
      if (!input.cancelled)
        input.steps.push({
          stage: 'config',
          state: 'error',
          offsetMs: Math.round(performance.now() - start),
          reason:
            error instanceof ConnectionError
              ? error.reason
              : input.steps.length
                ? 'TEST_FAILED'
                : 'INVALID_PROFILE',
        })
    } finally {
      try {
        await (active.stopping || ssh.disconnect())
      } finally {
        active = undefined
      }
    }
    input.finished = true
    return buildReport(input)
  }
  return { run, cancel, close: () => cancel(active?.id) }
}

module.exports = { createConnectionTests }
