import { useRef, useEffect, useLayoutEffect, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'

function Details({ row, anchor, hide }) {
  const tip = useRef()
  useLayoutEffect(() => {
    const el = tip.current
    const rect = anchor.getBoundingClientRect()
    if (anchor.closest('.sidebar') && rect.right + el.offsetWidth + 20 < innerWidth) {
      el.style.left = rect.right + 13 + 'px'
      el.style.top =
        Math.max(
          8,
          Math.min(
            rect.top + (rect.height - el.offsetHeight) / 2,
            innerHeight - el.offsetHeight - 8,
          ),
        ) + 'px'
      return
    }
    el.style.left = Math.max(8, Math.min(rect.left, innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top =
      Math.max(
        8,
        rect.bottom + el.offsetHeight + 12 > innerHeight
          ? rect.top - el.offsetHeight - 5
          : rect.bottom + 5,
      ) + 'px'
  }, [anchor, row])
  useEffect(() => {
    const escape = (e) => {
      if (e.key === 'Escape') hide()
    }
    addEventListener('keydown', escape)
    return () => removeEventListener('keydown', escape)
  }, [hide])
  return createPortal(
    <div className="projectDetails" role="tooltip" ref={tip}>
      <div>{row.project.directory}</div>
      <small>{row.address}</small>
    </div>,
    document.body,
  )
}

// A delayed pointer preview should not steal focus, initiate SSH, or cover
// other rows when the list scrolls.
export default function ProjectName({ row, children, className, ...props }) {
  const anchor = useRef()
  const timer = useRef()
  const [show, set] = useState(false)
  const hide = useCallback(function dismiss(event) {
    // A streaming transcript can scroll independently of the project list.
    if (event?.type === 'scroll' && event.target instanceof Element) {
      if (!event.target.contains(anchor.current)) return
    }
    clearTimeout(timer.current)
    removeEventListener('scroll', dismiss, true)
    removeEventListener('resize', dismiss)
    removeEventListener('blur', dismiss)
    set(false)
  }, [])
  function preview() {
    clearTimeout(timer.current)
    addEventListener('scroll', hide, true)
    addEventListener('resize', hide)
    addEventListener('blur', hide)
    timer.current = setTimeout(() => set(true), 400)
  }
  useEffect(() => {
    return () => {
      clearTimeout(timer.current)
      removeEventListener('scroll', hide, true)
      removeEventListener('resize', hide)
      removeEventListener('blur', hide)
    }
  }, [])
  return (
    <div
      {...props}
      className={className}
      ref={anchor}
      onMouseEnter={preview}
      onMouseLeave={hide}
      onPointerDown={hide}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) preview()
      }}
      onBlur={hide}
      onKeyDownCapture={(e) => {
        if (e.key === 'Escape') hide()
      }}
    >
      {children}
      {show && <Details row={row} anchor={anchor.current} hide={hide} />}
    </div>
  )
}
