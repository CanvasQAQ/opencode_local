import { useId, useLayoutEffect, useRef, useState } from 'react'
import './navigation.css'

// Native popovers provide light dismissal, Escape and anchor positioning.
// Return to the trigger before opening a modal so it inherits the right focus.
export default function PopupButton({ label, popupClass, trigger, children, ...props }) {
  const id = useId()
  const button = useRef()
  const popup = useRef()
  const initialFocus = useRef(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    if (props.disabled) popup.current.hidePopover()
  }, [props.disabled])
  useLayoutEffect(() => {
    if (!open || initialFocus.current === null) return
    const items = [...popup.current.querySelectorAll('button:enabled')]
    items.at(initialFocus.current)?.focus()
    initialFocus.current = null
  }, [open])
  function close() {
    popup.current.hidePopover()
    button.current.focus({ preventScroll: true })
  }
  function move(event) {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      close()
      return
    }
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    if (!open) {
      initialFocus.current = event.key === 'ArrowDown' ? 0 : -1
      button.current.click()
      return
    }
    const items = [...popup.current.querySelectorAll('button:enabled')]
    const index = items.indexOf(document.activeElement)
    const next = event.key === 'ArrowDown' ? index + 1 : (index < 0 ? 0 : index) - 1
    items[(next + items.length) % items.length]?.focus()
  }
  return (
    <>
      <button
        type="button"
        ref={button}
        aria-haspopup="dialog"
        aria-controls={id}
        aria-expanded={open}
        popoverTarget={id}
        onKeyDown={move}
        {...props}
      >
        {trigger}
      </button>
      <section
        id={id}
        ref={popup}
        popover="auto"
        className={'navPopup ' + popupClass}
        role="dialog"
        aria-label={label}
        onKeyDown={move}
        onBeforeToggle={(event) => setOpen(event.newState === 'open')}
      >
        {open && children(close)}
      </section>
    </>
  )
}
