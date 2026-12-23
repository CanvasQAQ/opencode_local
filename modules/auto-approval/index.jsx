import { preferences } from './store.cjs'
import { keyOf } from '../../renderer/permission-lock.cjs'
import runner from './runner.cjs'
import { fromParts, resolveRequest } from './request.cjs'
import { planRule } from './rules.cjs'
import { AddRule, History, Settings, ruleTitle } from './Settings'

// The host mounts Action and Controls as siblings. Share only the plan for the
// visible permission, keyed by the request object, for this plugin instance.
const cards = new WeakMap()
const listeners = new Set()
function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function useCard(context, active, editing) {
  const { d, id, directory, api, online } = context
  const item = id && d.permission[id]?.[0]
  const parts = d.part[item?.tool?.messageID]
  useLayoutEffect(() => {
    if (
      editing ||
      !online ||
      !item ||
      !['bash', 'shell', 'external_directory'].includes(item.permission)
    )
      return
    const ac = new AbortController()
    async function prepare() {
      const seed =
        fromParts(item, parts) ??
        (await resolveRequest(item, api, AbortSignal.any([ac.signal, AbortSignal.timeout(12000)])))
      if (!seed || ac.signal.aborted) return
      const rules = active || (await preferences(context)).rules
      if (ac.signal.aborted) return
      const plan = planRule(seed, rules, directory)
      if (!plan) return
      cards.set(item, { plan, rules })
      for (const listener of listeners) listener()
    }
    // If we cannot establish an applicable rule, keep the normal manual actions.
    prepare().catch(() => {})
    return () => {
      ac.abort()
      if (cards.delete(item)) for (const listener of listeners) listener()
    }
  }, [online, item, parts, active, directory, api, editing])
}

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
      if (attempts.has(key) || jobs.current.has(key)) continue
      const job = runner.startApproval({
        api,
        item,
        parts: d.part[item.tool?.messageID],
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

function ApprovalMenu({ enabled, project, online, dialog, toggle, open, openHistory }) {
  const uid = React.useId()
  const trigger = useRef()
  const popup = useRef()
  const [expanded, setExpanded] = useState(false)
  const scope = enabled && !project ? '当前会话及子会话' : '项目全部会话'
  const hint = enabled ? '自动批准 · ' + scope : '自动批准已关闭'
  useLayoutEffect(() => {
    if (dialog || !online) popup.current.hidePopover()
  }, [dialog, online])
  function show(action) {
    popup.current.hidePopover()
    trigger.current.focus()
    action()
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="icon approvalShield"
        popoverTarget={uid}
        aria-haspopup="dialog"
        aria-expanded={expanded}
        aria-controls={uid}
        aria-label="自动批准设置"
        aria-description={hint}
        data-enabled={enabled}
        interestfor={expanded || dialog ? undefined : uid + '-hint'}
        disabled={!online}
      >
        {enabled ? <ShieldCheck size={18} /> : <Shield size={18} />}
      </button>
      {!expanded && !dialog && (
        <span className="approvalHint" id={uid + '-hint'} popover="hint" role="tooltip">
          {hint}
        </span>
      )}
      <section
        ref={popup}
        id={uid}
        className="approvalPopup"
        popover="auto"
        role="dialog"
        aria-label="自动批准"
        onBeforeToggle={(event) => setExpanded(event.newState === 'open')}
      >
        <div className="ruleToggle">
          <span>
            <strong>自动批准</strong>
            <small id={uid + '-scope'}>{scope}</small>
          </span>
          <label>
            <input
              type="checkbox"
              role="switch"
              aria-label="自动批准"
              aria-describedby={uid + '-scope'}
              checked={enabled}
              onChange={toggle}
            />
          </label>
        </div>
        <button type="button" onClick={() => show(open)}>
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 7h4m6 0h8M3 17h9m6 0h3" />
            <circle cx="10" cy="7" r="3" />
            <circle cx="15" cy="17" r="3" />
          </svg>
          规则设置
        </button>
        <button type="button" onClick={() => show(openHistory)}>
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
          批准记录
        </button>
      </section>
    </>
  )
}

export function Controls(context) {
  // The visible session is null in the background. Its project's selection
  // survives navigation so a session rule stays bound to the original root.
  const { id, selectedID = id, pluginRef, directory, online, report } = context
  const [active, setActive] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [records, setRecords] = useState([])
  const generation = useRef(0)
  const project = active?.root === '*'
  const enabled = project || (!!selectedID && active?.root === selectedID)
  const Panel = dialog?.panel
  useCard(context, enabled ? active.rules : null, Panel === Settings)
  useLayoutEffect(() => {
    if (!online) setActive(null)
    if (!project && active && active.root !== selectedID) setActive(null)
    setDialog(null)
    return () => {
      generation.current++
    }
  }, [online, id, selectedID])
  useQuickApproval({
    ...context,
    root: active?.root,
    rules: enabled ? active.rules : null,
    record: (entry) => setRecords((list) => [...list, { ...entry, time: Date.now() }].slice(-100)),
  })
  useLayoutEffect(() => {
    if (id === null) return
    pluginRef.current = open
    return () => {
      pluginRef.current = null
    }
  })
  async function toggle() {
    const token = ++generation.current
    if (enabled) return setActive(null)
    try {
      const { rules } = await preferences(context)
      if (token === generation.current) setActive({ root: '*', rules: { ...rules, enabled: true } })
    } catch (error) {
      if (token === generation.current) report(error.message)
    }
  }
  function openHistory() {
    generation.current++
    setDialog({ panel: History })
  }
  async function open(item) {
    const token = ++generation.current
    try {
      const saved = item ? cards.get(item) : await preferences(context)
      if (saved && token === generation.current)
        setDialog({ ...saved, panel: item ? AddRule : Settings })
    } catch (error) {
      if (token === generation.current) report(error.message)
    }
  }
  async function save(value, all) {
    const token = generation.current
    const { rules } = await preferences(context, value)
    if (token === generation.current)
      setActive(value.enabled ? { root: all ? '*' : id, rules: { ...rules, enabled: true } } : null)
  }
  if (id === null) return null
  return (
    <>
      {(context.pinned || enabled) && (
        <ApprovalMenu
          key={id}
          {...{ enabled, project, online, dialog, toggle, open, openHistory }}
        />
      )}
      {dialog &&
        createPortal(
          <Panel
            {...dialog}
            rules={{ ...dialog.rules, enabled }}
            project={!enabled || project}
            id={id}
            directory={directory}
            records={records}
            save={save}
            close={() => {
              generation.current++
              setDialog(null)
            }}
          />,
          document.getElementById('root') || document.body,
        )}
    </>
  )
}
export function Action({ item, busy, open }) {
  const plan = React.useSyncExternalStore(subscribe, () => cards.get(item)?.plan)
  if (!plan) return null
  return (
    <Button variant="ghost" size="sm" onClick={open} disabled={busy}>
      {ruleTitle(plan)}
    </Button>
  )
}
