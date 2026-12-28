import { memo, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleOff,
  ListChecks,
  LoaderCircle,
} from 'lucide-react'
import './todos.css'

const states = new Map([
  ['pending', [Circle, '待开始']],
  ['completed', [CircleCheck, '已完成']],
  ['in_progress', [CircleDashed, '当前任务']],
  ['cancelled', [CircleOff, '已取消']],
])

function Status({ state, running }) {
  const [Icon, label] = states.get(state) || [ListChecks, '任务']
  return state === 'in_progress' && running ? (
    <LoaderCircle size={15} role="img" aria-label="进行中" className="spin" />
  ) : (
    <Icon size={15} role="img" aria-label={label} />
  )
}

export default memo(function TodoList({ progress, running, composer }) {
  const { items, completed, cancelled, current, index, finished, title } = progress
  const [open, setOpen] = useState(false)
  const id = useId()
  const toggle = useRef(null)
  const list = useRef(null)

  // A live update may remove the whole list while it has keyboard focus.
  useLayoutEffect(
    () => () => {
      if (document.activeElement === toggle.current || document.activeElement === list.current)
        composer.current.focus?.()
    },
    [composer],
  )

  // Collapse on the transition to a terminal snapshot, not on every refresh.
  useLayoutEffect(() => {
    if (!finished) return
    if (list.current === document.activeElement) toggle.current.focus({ preventScroll: true })
    setOpen(false)
  }, [finished])

  useLayoutEffect(() => {
    if (!open || index < 0) return
    const panel = list.current
    const row = panel.children[index]
    // Scroll only this list. Keep the message viewport and the caret in place.
    const reveal = () => {
      panel.scrollTop = row.offsetTop - Math.max(0, (panel.clientHeight - row.offsetHeight) / 2)
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [open, index])

  const label = open ? '任务进度' : title
  const state = finished ? (cancelled ? 'cancelled' : 'completed') : items[index]?.status
  return (
    <div className="todos">
      <button
        ref={toggle}
        type="button"
        aria-controls={id}
        aria-expanded={open}
        aria-live="polite"
        aria-atomic="true"
        onClick={() => setOpen(!open)}
        aria-label={`${!open && running ? '进行中，' : ''}${label}，已完成 ${completed} 项，共 ${items.length} 项`}
      >
        {open ? <ListChecks size={16} /> : <Status state={state} running={running} />}
        <span title={open ? undefined : title}>{label}</span>
        <span className="todoCount">
          {completed}/{items.length}
        </span>
        <ChevronRight className="disclosureArrow" size={14} aria-hidden="true" />
      </button>
      <ol
        id={id}
        ref={list}
        hidden={!open}
        aria-label="任务列表"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          toggle.current.focus({ preventScroll: true })
          setOpen(false)
        }}
      >
        {open &&
          items.map((item, i) => (
            <li key={i} data-status={item.status} aria-current={i === current ? 'step' : undefined}>
              <Status state={item.status} running={running && i === current} />
              <span>{item.content}</span>
            </li>
          ))}
      </ol>
    </div>
  )
})
