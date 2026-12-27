import { useQuickApproval } from '../auto-approval/useQuickApproval'
import { History, Toggle } from '../auto-approval/Settings'
import policy from './policy.cjs'

const rules = { enabled: true }
// Pauses survive an SSH reconnect, without changing the regular plugin's saved rules.
const paused = new Set()

export function Controls(context) {
  const { id, profileID, directory, pluginRef, online, pinned } = context
  const project = profileID + '\0' + directory
  const [enabled, setEnabled] = useState(() => !paused.has(project))
  const [records, setRecords] = useState([])
  const [open, setOpen] = useState(false)
  useQuickApproval({
    ...context,
    root: '*',
    rules: enabled ? rules : null,
    policy,
    record: (entry) => setRecords((list) => [...list, { ...entry, time: Date.now() }].slice(-100)),
  })
  useLayoutEffect(() => {
    setOpen(false)
    if (id === null || !online) return
    pluginRef.current = () => setOpen(true)
    return () => {
      pluginRef.current = null
    }
  }, [id, online, pluginRef])
  if (id === null) return null

  function change(on) {
    if (on) paused.delete(project)
    else paused.add(project)
    setEnabled(on)
  }
  const hint = enabled ? '直接批准 · 强制或递归删除需确认' : '本项目已暂停直接批准'
  return (
    <>
      {(pinned || enabled) && (
        <button
          type="button"
          className="icon approvalShield"
          aria-label="直接批准设置"
          aria-haspopup="dialog"
          aria-description={hint}
          title={hint}
          data-enabled={enabled}
          disabled={!online}
          onClick={() => setOpen(true)}
        >
          {enabled ? <ShieldCheck size={18} /> : <Shield size={18} />}
        </button>
      )}
      {open &&
        createPortal(
          <History
            records={records}
            close={() => setOpen(false)}
            toggle={<Toggle label="本项目自动批准" checked={enabled} change={change} />}
          />,
          document.getElementById('root') || document.body,
        )}
    </>
  )
}

// Leave the original manual buttons on requests that need a decision.
export function Action() {
  return null
}
