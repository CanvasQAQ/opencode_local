import { keyOf } from '../../renderer/permission-lock.cjs'
import runner from './runner.cjs'

export function useQuickApproval({
  root,
  api,
  d,
  online,
  directory,
  rules,
  policy,
  attempts,
  record,
  reconcile,
  update,
}) {
  const jobs = useRef(new Map())
  const refreshTimer = useRef()
  function refreshSoon() {
    if (!refreshTimer.current)
      refreshTimer.current = setTimeout(() => {
        refreshTimer.current = undefined
        void reconcile()
      }, 150)
  }
  useLayoutEffect(() => {
    const requests = Object.values(d.permission).flat()
    const pending = online && d.ready && d.live && rules?.enabled ? requests : []
    const sessions = pending.length ? runner.scopedSessions(d.session, directory, root) : null
    const wanted = new Map(
      pending
        .filter((item) => sessions.has(item.sessionID))
        .map((item) => [keyOf(directory, item), item]),
    )
    for (const [key, job] of jobs.current) {
      if (
        !wanted.has(key) ||
        job.rules !== rules ||
        job.api !== api ||
        job.snapshot !== JSON.stringify(wanted.get(key))
      ) {
        job.cancel()
        jobs.current.delete(key)
      }
    }
    const initialCheck = runner.preflight(api)
    for (const [key, item] of wanted) {
      if (attempts.has(key) || jobs.current.has(key)) continue
      const job = runner.startApproval({
        api,
        item,
        parts: d.part[item.tool?.messageID],
        directory,
        rules,
        policy,
        attempts,
        record,
        initialCheck,
        reconcile: refreshSoon,
        update,
      })
      if (job)
        jobs.current.set(key, Object.assign(job, { rules, api, snapshot: JSON.stringify(item) }))
    }
  })
  useLayoutEffect(
    () => () => {
      for (const job of jobs.current.values()) job.cancel()
      jobs.current.clear()
      clearTimeout(refreshTimer.current)
    },
    [],
  )
}
