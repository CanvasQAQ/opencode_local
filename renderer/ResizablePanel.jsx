import { useEffect, useRef, useState } from 'react'

const clamp = (value, min, max) => Math.round(Math.max(min, Math.min(max, value)))

// Fit both saved widths in the window without changing either preference.
export function usePanelSizes(host, sidebarHidden) {
  const [viewport, setViewport] = useState(window.innerWidth)
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const room = viewport - 340 // Minimum chat width.
  const leftMin = 208
  const leftMax = Math.min(520, room)
  const rightMin = 270
  const preferred = host.desk.preferences.sidebarWidth ?? (viewport <= 1020 ? 224 : 268)
  const left = clamp(preferred, leftMin, leftMax)
  const splitLeft = clamp(left, leftMin, room - rightMin)
  const rightMax = Math.max(rightMin, room - (sidebarHidden ? 0 : splitLeft))
  const right = clamp(host.ctx.inspectorWidth ?? Math.min(viewport * 0.36, 420), rightMin, rightMax)
  return {
    sidebar: (inspecting) => ({
      width: inspecting ? splitLeft : left,
      min: leftMin,
      max: Math.max(leftMin, inspecting ? Math.min(leftMax, room - right) : leftMax),
      save: (width) => host.desk.preference('sidebarWidth', width ?? null),
    }),
    inspector: {
      width: right,
      min: rightMin,
      max: rightMax,
      save: (inspectorWidth) => host.patch({ inspectorWidth }),
    },
  }
}

// Keep pointer moves local to the panel. Only commit a preference on release.
export default function ResizablePanel({ size, right = false, children, ...props }) {
  const { width, min, max, save } = size
  const [drag, setDrag] = useState(null)
  const start = useRef()
  const direction = right ? -1 : 1
  const at = (x) => clamp(start.current.width + direction * (x - start.current.x), min, max)
  const current = clamp(drag ?? width, min, max)
  const handle = (
    <div
      className="panelResize"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={right ? '调整右侧栏宽度' : '调整左侧栏宽度'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={current}
      aria-valuetext={current + ' 像素'}
      title="拖动调整宽度，双击复原"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return
        e.preventDefault()
        start.current = { id: e.pointerId, x: e.clientX, width: current }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (start.current?.id === e.pointerId) setDrag(at(e.clientX))
      }}
      onPointerUp={async (e) => {
        if (start.current?.id !== e.pointerId) return
        const next = at(e.clientX)
        start.current = null
        // Keep the preview until the desktop acknowledges the new preference.
        try {
          if (next !== width) await save(next)
        } finally {
          if (!start.current) setDrag(null)
        }
      }}
      onLostPointerCapture={(e) => {
        if (start.current?.id !== e.pointerId) return
        start.current = null
        setDrag(null)
      }}
      onDoubleClick={() => save()}
      onKeyDown={(e) => {
        const sizes = {
          ArrowLeft: width - direction * 16,
          ArrowRight: width + direction * 16,
          Home: min,
          End: max,
          Enter: undefined,
        }
        if (!Object.hasOwn(sizes, e.key)) return
        e.preventDefault()
        if (e.key === 'Enter') return save()
        const next = clamp(sizes[e.key], min, max)
        if (next !== width) save(next)
      }}
    />
  )
  return (
    <aside {...props} style={{ width: current }}>
      {right && handle}
      {children}
      {!right && handle}
    </aside>
  )
}
