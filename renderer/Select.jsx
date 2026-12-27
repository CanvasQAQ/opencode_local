import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import './select.css'

function Choices({ id, label, value, options, searchable, done }) {
  const focus = useRef(null)
  const [query, search] = useState('')
  const [cursor, highlight] = useState(value)
  const terms = query.trim().toLowerCase().split(/\s+/)
  const rows = query
    ? options.filter((item) => {
        const text = (item.label + ' ' + (item.detail || '')).toLowerCase()
        return terms.every((term) => text.includes(term))
      })
    : options
  const enabled = rows.filter((item) => !item.disabled)
  const active = enabled.find((item) => item.value === cursor) || enabled[0]
  const activeId = active && id + '-' + rows.indexOf(active)
  useLayoutEffect(() => {
    focus.current.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId, query])

  function key(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Tab') return done()
    const down = e.key === 'ArrowDown'
    if (down || e.key === 'ArrowUp') {
      e.preventDefault()
      const index = enabled.indexOf(active) + (down ? 1 : -1)
      if (active) highlight(enabled[(index + enabled.length) % enabled.length].value)
    } else if (!searchable && (e.key === 'Home' || e.key === 'End')) {
      e.preventDefault()
      highlight(enabled.at(e.key === 'Home' ? 0 : -1)?.value)
    } else if (e.key === 'Enter' || (!searchable && e.key === ' ')) {
      e.preventDefault()
      if (active) done(active)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      done()
    } else if (!searchable && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const start = enabled.indexOf(active) + 1
      const match = [...enabled.slice(start), ...enabled.slice(0, start)].find((item) =>
        item.label.toLowerCase().startsWith(e.key.toLowerCase()),
      )
      if (match) highlight(match.value)
    }
  }

  return (
    <>
      {searchable && (
        <div className="ui-select-search">
          <Search size={15} aria-hidden="true" />
          <input
            ref={focus}
            role="combobox"
            aria-label={'搜索' + label}
            placeholder={'搜索' + label}
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            spellCheck={false}
            autoComplete="off"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              highlight(e.target.value ? undefined : value)
            }}
            onKeyDown={key}
          />
        </div>
      )}
      <div
        id={id}
        className="ui-select-list"
        role="listbox"
        aria-label={label}
        ref={searchable ? null : focus}
        tabIndex={-1}
        aria-activedescendant={searchable ? undefined : activeId}
        onKeyDown={key}
      >
        {rows.map((item, index) => (
          <div
            key={item.value}
            id={id + '-' + index}
            role="option"
            aria-label={item.detail ? item.label : undefined}
            aria-description={item.detail}
            aria-selected={item.value === value}
            aria-disabled={item.disabled || undefined}
            data-active={active === item || undefined}
            onMouseDown={(e) => e.preventDefault()}
            onPointerMove={() => !item.disabled && highlight(item.value)}
            onClick={() => !item.disabled && done(item)}
          >
            {item.icon}
            <span>
              {item.label}
              {item.detail && <small>{item.detail}</small>}
            </span>
            {item.value === value && <Check size={15} aria-hidden="true" />}
          </div>
        ))}
      </div>
      {!rows.length && <div role="status">无匹配项</div>}
    </>
  )
}

export default function Select({
  label,
  value,
  onChange,
  options,
  disabled,
  placeholder,
  className = '',
  icon,
  searchable = false,
}) {
  const id = useId()
  const trigger = useRef(null)
  const popup = useRef(null)
  const [open, setOpen] = useState(false)
  const items = options.map((item) =>
    typeof item === 'string' ? { value: item, label: item } : item,
  )
  const selected = items.find((item) => item.value === value)
  const text = selected?.label ?? placeholder ?? label
  const description = selected?.detail ? text + '\n' + selected.detail : text
  function done(item) {
    popup.current.hidePopover()
    trigger.current.focus({ preventScroll: true })
    if (item && item.value !== value) onChange(item.value)
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={('ui-select ' + className).trim()}
        value={value}
        disabled={disabled || !items.some((item) => !item.disabled)}
        aria-label={label}
        aria-description={description}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id + '-list' : undefined}
        title={description}
        popoverTarget={id}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          if (!open) e.currentTarget.click()
        }}
      >
        {selected?.icon ?? icon}
        <span>{text}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <div
        id={id}
        ref={popup}
        className="ui-select-popup"
        popover="auto"
        onToggle={(e) => setOpen(e.newState === 'open')}
      >
        {open && (
          <Choices id={id + '-list'} options={items} {...{ label, value, searchable, done }} />
        )}
      </div>
    </>
  )
}
