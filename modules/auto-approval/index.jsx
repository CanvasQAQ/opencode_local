import { preferences } from './store.cjs'
import { keyOf } from '../../renderer/permission-lock.cjs'
import runner from './runner.cjs'
import Settings from './Settings'

function useQuickApproval({
  root,
  api,
  d,
  online,
  directory,
  rules,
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
      if (attempts.has(key)) continue
      const job = runner.startApproval({
        api,
        item,
        directory,
        rules,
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

export function Controls(context) {
  const { id, pluginRef, directory, online, report } = context
  const [active, setActive] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [records, setRecords] = useState([])
  const generation = useRef(0)
  const project = active?.root === '*'
  const enabled = project || (!!id && active?.root === id)
  useLayoutEffect(() => {
    if (!online) setActive(null)
    if (!project && active && active.root !== id) setActive(null)
    setDialog(null)
    return () => {
      generation.current++
    }
  }, [online, id])
  useQuickApproval({
    ...context,
    root: active?.root,
    rules: enabled ? active.rules : null,
    record: (entry) => setRecords((list) => [...list, entry].slice(-100)),
  })
  useLayoutEffect(() => {
    pluginRef.current = open
    return () => {
      pluginRef.current = null
    }
  })
  async function open(seed) {
    const token = ++generation.current
    try {
      const saved = await preferences(context)
      if (token === generation.current) setDialog({ ...saved, seed })
    } catch (error) {
      report(error.message)
    }
  }
  async function save(value, all) {
    const token = generation.current
    const { rules } = await preferences(context, value)
    if (token === generation.current)
      setActive(value.enabled ? { root: all ? '*' : id, rules: { ...rules, enabled: true } } : null)
  }
  const hint = enabled
    ? (project ? '项目全部会话' : '当前会话及子会话') + ' · 点击关闭自动批准'
    : '自动批准已关闭 · 打开设置'
  const hintID = React.useId()
  return (
    <>
      {(context.pinned || enabled) && (
        <span className="approvalControl">
          <button
            type="button"
            className="icon approvalShield"
            aria-pressed={enabled}
            aria-label={enabled ? '关闭自动批准' : '自动批准设置'}
            aria-description={hint}
            interestfor={dialog ? undefined : hintID}
            onClick={() => (enabled ? setActive(null) : open())}
            disabled={!online}
          >
            {enabled ? <ShieldCheck size={17} /> : <Shield size={17} />}
          </button>
          {!dialog && (
            <span className="approvalHint" id={hintID} popover="hint" role="tooltip">
              {hint}
            </span>
          )}
          {enabled && (
            <button
              type="button"
              className="icon approvalOptions"
              aria-label="自动批准设置"
              title="规则与记录"
              onClick={() => open()}
            >
              <ChevronDown size={13} />
            </button>
          )}
        </span>
      )}
      {dialog &&
        createPortal(
          <Settings
            {...dialog}
            rules={{ ...dialog.rules, enabled }}
            project={project}
            id={id}
            directory={directory}
            records={records}
            save={save}
            close={() => {
              generation.current++
              setDialog(null)
            }}
          />,
          document.body,
        )}
    </>
  )
}
export function Action({ item, busy, open }) {
  if (
    item.permission !== 'external_directory' &&
    !(['bash', 'shell'].includes(item.permission) && item.metadata?.command)
  )
    return null
  return (
    <Button variant="ghost" size="sm" onClick={open} disabled={busy}>
      添加快速规则
    </Button>
  )
}
