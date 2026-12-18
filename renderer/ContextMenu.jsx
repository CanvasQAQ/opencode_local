import { useLayoutEffect, useRef } from 'react'

export default function ContextMenu({ target, close, label, children }) {
  const ref = useRef()
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    dialog.style.left = Math.max(6, Math.min(target.x, innerWidth - dialog.offsetWidth - 6)) + 'px'
    dialog.style.top = Math.max(6, Math.min(target.y, innerHeight - dialog.offsetHeight - 6)) + 'px'
    return () => dialog.close()
  }, [target])
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className="contextMenu"
      onKeyDown={(e) => {
        if (e.target.matches('input') || !['ArrowDown', 'ArrowUp'].includes(e.key)) return
        e.preventDefault()
        const items = [...ref.current.querySelectorAll('button:enabled')]
        const i = items.indexOf(document.activeElement)
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      }}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div>{children}</div>
    </dialog>
  )
}
