import { useId, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowUp, ArrowDown, Pin, PinOff, LoaderCircle } from 'lucide-react'
import './plugin-status.css'

// Both the compact indicator and the full chart use the same sample range.
function Chart({ values, bars = false, wide = false }) {
  const width = wide ? 240 : 24
  const height = wide ? 44 : 24
  const low = Math.min(...values)
  const span = Math.max(...values) - low
  const step = (width - 4) / Math.max(1, values.length - 1)
  const points = values.map((value, i) => [
    values.length === 1 ? width / 2 : 2 + i * step,
    span ? height - 3 - ((value - low) / span) * (height - 6) : height / 2,
  ])
  return (
    <svg
      viewBox={'0 0 ' + width + ' ' + height}
      className={wide ? 'statusChart' : undefined}
      role={wide ? 'img' : undefined}
      aria-label={wide ? values.join(', ') : undefined}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    >
      {bars ? (
        points.map(([x, y], index) => (
          <line
            key={index}
            x1={x}
            x2={x}
            y1={y}
            y2={height - 2}
            strokeWidth={Math.min(3, step * 0.75)}
          />
        ))
      ) : points.length === 1 ? (
        <circle cx={points[0][0]} cy={points[0][1]} r="1" />
      ) : (
        <polyline points={points.join(' ')} />
      )}
    </svg>
  )
}

function Shape({ shape: s }) {
  // Never spread a plugin object onto a DOM node.
  const paint = { 'data-color': s.color, fill: s.filled ? 'currentColor' : 'none' }
  switch (s.type) {
    case 'circle':
      return <circle {...paint} cx={s.cx} cy={s.cy} r={s.r} />
    case 'line':
      return <line {...paint} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} />
    case 'rect':
      return <rect {...paint} x={s.x} y={s.y} width={s.width} height={s.height} />
    case 'polyline':
      return <polyline {...paint} points={s.points.join(' ')} />
  }
}

function Graphic({ icon, icons }) {
  switch (icon.type) {
    case 'icon': {
      const Glyph = icons.get(icon.name) || icons.get('puzzle')
      return <Glyph />
    }
    case 'spinner':
      return <LoaderCircle className="spin" />
    case 'text':
      return <span className="statusText">{icon.text}</span>
    case 'sparkline':
    case 'bars':
      return <Chart values={icon.values} bars={icon.type === 'bars'} />
    case 'vector':
      return (
        <svg
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {icon.shapes.map((s, i) => (
            <Shape key={i} shape={s} />
          ))}
        </svg>
      )
  }
  const fraction = icon.value / icon.max
  if (icon.type === 'ring')
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8">
        <circle opacity=".2" cx="12" cy="12" r="9" />
        <circle
          cx="12"
          cy="12"
          r="9"
          transform="rotate(-90 12 12)"
          pathLength="100"
          strokeDasharray={fraction * 100 + ' 100'}
        />
      </svg>
    )
  if (icon.type === 'segments')
    return (
      <svg viewBox="0 0 24 24" fill="currentColor">
        {[0, 1, 2, 3, 4].map((i) => (
          <rect
            key={i}
            x={i * 5}
            y="6"
            width="3.5"
            height="12"
            rx="1"
            opacity={i < fraction * 5 ? 1 : 0.2}
          />
        ))}
      </svg>
    )
  return (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <rect opacity=".2" width="24" height="8" y="8" rx="2" />
      <rect width={24 * fraction} height="8" y="8" rx="2" />
    </svg>
  )
}

function Details({ item, info, status }) {
  const title = info?.title || item.title
  const text = typeof info === 'string' ? info : info?.text
  return (
    <>
      <header>
        <strong>{title}</strong>
        {title !== item.plugin.name && <small>{item.plugin.name}</small>}
      </header>
      {text && <div className="statusBody">{text}</div>}
      {info?.content?.map((block, index) => {
        switch (block.type) {
          case 'text':
            return (
              <div key={index} className="statusBody">
                {block.text}
              </div>
            )
          case 'row':
            return (
              <div key={index} className="statusPair">
                <span>{block.label}</span>
                <span>{block.value}</span>
              </div>
            )
          case 'progress':
            return <progress key={index} aria-label={title} max={block.max} value={block.value} />
          case 'chart':
            return <Chart key={index} values={block.values} wide />
          case 'divider':
            return <hr key={index} />
          case 'button':
            return (
              <button
                type="button"
                key={index}
                disabled={!status.canRun(item.plugin, block.command)}
                onClick={() => status.run(item.plugin, block.command)}
              >
                {block.title}
              </button>
            )
        }
      })}
    </>
  )
}

function StatusButton({ item, status, closeMenu }) {
  const id = useId()
  const ref = useRef()
  const [open, setOpen] = useState(false)
  const [hint, setHint] = useState(false)
  const { icon, title, tooltip, onClick, plugin } = item
  const direct = onClick?.type === 'command'
  if (direct && open) setOpen(false)
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={closeMenu ? 'statusEntry' : 'statusTrigger'}
        aria-label={title}
        aria-description={title === plugin.name ? undefined : plugin.name}
        disabled={direct && !status.canRun(plugin, onClick.command)}
        interestfor={open ? undefined : id + '-hint'}
        aria-haspopup={direct ? undefined : 'dialog'}
        aria-controls={direct ? undefined : id}
        aria-expanded={direct ? undefined : open}
        popoverTarget={direct ? undefined : id}
        onKeyDown={(e) => {
          // Escape closes only the nested popover, leaving the profile menu open.
          if (open && e.key === 'Escape') e.stopPropagation()
        }}
        onClick={
          direct
            ? () => {
                closeMenu?.()
                status.run(plugin, onClick.command)
              }
            : undefined
        }
      >
        <span
          className="statusGraphic"
          data-type={icon.type}
          data-color={icon.color}
          aria-hidden="true"
        >
          <Graphic icon={icon} icons={status.icons} />
          {icon.badge && <span className="statusBadge">{icon.badge}</span>}
        </span>
        {closeMenu && <span className="statusTitle">{title}</span>}
      </button>
      <section
        id={id + '-hint'}
        className="statusBox statusHint"
        popover="hint"
        role="tooltip"
        onBeforeToggle={(e) => setHint(e.newState === 'open')}
      >
        {hint && <Details item={item} info={tooltip} />}
      </section>
      {!direct && (
        <section
          id={id}
          popover="auto"
          className="statusBox statusPopup"
          role="dialog"
          aria-label={onClick?.title || title}
          onBeforeToggle={(e) => setOpen(e.newState === 'open')}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') {
              e.preventDefault()
              e.currentTarget.hidePopover()
              ref.current.focus({ preventScroll: true })
            }
          }}
        >
          {open && <Details item={item} info={onClick || tooltip} status={status} />}
        </section>
      )}
    </>
  )
}

function StatusMenu({ desk, items, status, close }) {
  function save(index, move) {
    const layout = items.map(({ key, hidden }) => ({ key, hidden }))
    const row = layout[index]
    if (move) {
      layout.splice(index, 1)
      layout.splice(index + move, 0, row)
    } else row.hidden = !row.hidden
    // Reorder only the slots of visible plugins. Disabled plugins keep their place.
    const active = new Set(layout.map((entry) => entry.key))
    let next = 0
    const saved = desk.preferences.statusLayout.map((entry) =>
      active.has(entry.key) ? layout[next++] : entry,
    )
    const extra = layout.slice(next)
    const ordered = saved.concat(extra)
    // Prefer active entries if old, uninstalled plugins have filled the saved layout.
    let spare = Math.max(0, 256 - layout.length)
    const retained = ordered.filter((entry) => active.has(entry.key) || spare-- > 0)
    void desk.preference('statusLayout', retained.slice(0, 256))
  }
  return (
    <>
      <div className="statusList" role="group" aria-label="插件状态">
        {items.map((item, index) => {
          const PinIcon = item.hidden ? Pin : PinOff
          const label = (item.hidden ? '显示 ' : '隐藏 ') + item.title
          return (
            <div key={item.key} className="statusRow" data-hidden={item.hidden}>
              <StatusButton item={item} status={status} closeMenu={close} />
              {items.length > 1 && (
                <>
                  <button
                    type="button"
                    className="icon"
                    disabled={!index}
                    aria-label={'上移 ' + item.title}
                    title="上移"
                    onClick={() => save(index, -1)}
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon"
                    disabled={index === items.length - 1}
                    aria-label={'下移 ' + item.title}
                    title="下移"
                    onClick={() => save(index, 1)}
                  >
                    <ArrowDown size={14} />
                  </button>
                </>
              )}
              <button
                type="button"
                className="icon"
                aria-label={label}
                title={label}
                onClick={() => save(index, 0)}
              >
                <PinIcon size={14} />
              </button>
            </div>
          )
        })}
      </div>
      <hr />
    </>
  )
}

export function StatusFooter({ status, desk, children }) {
  const { source, active } = status
  useSyncExternalStore(source.subscribe, source.version)
  const layout = new Map(
    desk.preferences.statusLayout.map((row, index) => [row.key, { ...row, index }]),
  )
  const items = active
    .flatMap((plugin) =>
      (source.items.get(plugin.digest) || []).map((item) => {
        const key = plugin.id + '/' + item.id
        const saved = layout.get(key)
        return {
          ...item,
          plugin,
          key,
          hidden: saved?.hidden || false,
          order: saved?.index ?? layout.size,
        }
      }),
    )
    .sort((a, b) => a.order - b.order)
  const shown = items.filter((item) => !item.hidden).slice(0, 5)
  return (
    <>
      {children(
        items.length ? (close) => <StatusMenu {...{ desk, items, status, close }} /> : null,
      )}
      {!!shown.length && (
        <div className="statusStrip" role="group" aria-label="插件状态">
          {shown.map((item) => (
            <StatusButton key={item.key} {...{ item, status }} />
          ))}
        </div>
      )}
    </>
  )
}
