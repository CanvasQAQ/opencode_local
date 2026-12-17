import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Copy, Download, Link2, LoaderCircle, Minus, Plus, X } from 'lucide-react'
import { useFeedback } from './Feedback'
import './image-viewer.css'

const maxZoom = 8
const clamp = (value, min, max) => Math.max(min, Math.min(value, max))

function Control({ label, icon: Icon, children, ...props }) {
  return (
    <button type="button" title={label} aria-label={label} {...props}>
      {Icon ? <Icon size={17} aria-hidden="true" /> : children}
    </button>
  )
}

export default function ImageViewer({ image, close, copyImage, copyPath, download }) {
  const { setViewer } = useFeedback()
  const dialog = useRef(null)
  const stage = useRef(null)
  const drag = useRef(null)
  const timer = useRef()
  const [size, setSize] = useState(null)
  const [frame, setFrame] = useState({ width: 0, height: 0 })
  const [view, setView] = useState(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const ready = !!(size && frame.width && frame.height)
  const fit = ready ? Math.min(frame.width / size.width, frame.height / size.height, 2) : 1
  const minZoom = Math.min(0.1, fit)
  const zoom = view?.zoom ?? fit
  const dx = ready && view ? Math.max(0, (size.width * zoom - frame.width) / 2) : 0
  const dy = ready && view ? Math.max(0, (size.height * zoom - frame.height) / 2) : 0
  const x = clamp(view?.x ?? 0, -dx, dx)
  const y = clamp(view?.y ?? 0, -dy, dy)

  // Zoom around the pointer or, for the keyboard and toolbar, the stage centre.
  function scale(factor, px = 0, py = 0) {
    if (!ready) return
    const next = clamp(zoom * factor, minZoom, maxZoom)
    const ratio = next / zoom
    setView({ zoom: next, x: px + (x - px) * ratio, y: py + (y - py) * ratio })
  }
  function toggleSize() {
    if (ready) setView(view ? null : { zoom: 1, x: 0, y: 0 })
  }
  const wheel = useEffectEvent((event) => {
    event.preventDefault()
    const rect = stage.current.getBoundingClientRect()
    const rate = event.ctrlKey || event.deltaMode ? 0.012 : 0.0025
    scale(
      Math.exp(clamp(-event.deltaY * rate, -0.6, 0.6)),
      event.clientX - rect.left - rect.width / 2,
      event.clientY - rect.top - rect.height / 2,
    )
  })
  useLayoutEffect(() => {
    const modal = dialog.current
    const area = stage.current
    modal.showModal()
    area.focus({ preventScroll: true })
    const observer = new ResizeObserver(() => {
      setFrame({ width: area.clientWidth - 32, height: area.clientHeight - 32 })
    })
    observer.observe(area)
    area.addEventListener('wheel', wheel, { passive: false })
    return () => {
      clearTimeout(timer.current)
      area.removeEventListener('wheel', wheel)
      observer.disconnect()
      modal.close()
    }
  }, [])

  async function run(label, action) {
    clearTimeout(timer.current)
    setNotice(null)
    setBusy(true)
    try {
      const result = await action()
      if (label && result !== false && !result?.canceled) setNotice({ text: label })
    } catch (error) {
      setNotice({ text: error?.message || '操作失败', error: true })
    } finally {
      setBusy(false)
      if (dialog.current) timer.current = setTimeout(() => setNotice(null), 2400)
    }
  }

  function key(event) {
    event.stopPropagation()
    if (!ready || event.altKey) return
    switch (event.key) {
      case '+':
      case '=':
        scale(1.25)
        break
      case '-':
        scale(0.8)
        break
      case '0':
        setView(null)
        break
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown':
        if (dx || dy)
          setView({
            zoom,
            x: x + (event.key === 'ArrowLeft' ? 48 : event.key === 'ArrowRight' ? -48 : 0),
            y: y + (event.key === 'ArrowUp' ? 48 : event.key === 'ArrowDown' ? -48 : 0),
          })
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <dialog
      className="image-viewer"
      aria-label="图片预览"
      ref={dialog}
      onCancel={close}
      onKeyDown={key}
      onClick={(e) => {
        e.stopPropagation()
        if (e.target === stage.current || e.target === dialog.current) close()
      }}
    >
      <div className="viewer-bar">
        <span title={image.raw || image.name}>{image.name}</span>
        <div>
          <Control
            label="缩小"
            icon={Minus}
            disabled={!ready || zoom <= minZoom}
            onClick={() => scale(0.8)}
          />
          <Control label={view ? '适应窗口' : '原始大小'} disabled={!ready} onClick={toggleSize}>
            {ready ? Math.round(zoom * 100) + '%' : '—'}
          </Control>
          <Control
            label="放大"
            icon={Plus}
            disabled={!ready || zoom >= maxZoom}
            onClick={() => scale(1.25)}
          />
        </div>
        <div>
          <Control
            label="复制图片"
            icon={Copy}
            disabled={!ready || busy}
            onClick={() => run('已复制图片', copyImage)}
          />
          {image.raw && (
            <Control
              label="复制原始路径"
              icon={Link2}
              disabled={busy}
              onClick={() => run('已复制原始路径', copyPath)}
            />
          )}
          <Control
            label="下载图片"
            icon={Download}
            disabled={busy}
            onClick={() => run(null, download)}
          />
          <Control label="关闭图片预览" icon={X} onClick={close} />
        </div>
      </div>
      <div className="viewer-stage" ref={stage} tabIndex={-1}>
        {size === false ? (
          <span role="alert">无法显示此图片</span>
        ) : (
          <img
            src={image.url}
            alt={image.name}
            draggable={false}
            data-pan={!!(dx || dy) || undefined}
            onLoad={({ currentTarget: img }) =>
              setSize({ width: img.naturalWidth, height: img.naturalHeight })
            }
            onError={() => setSize(false)}
            onDoubleClick={toggleSize}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0 || !(dx || dy)) return
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { id: e.pointerId, x: e.clientX - x, y: e.clientY - y }
            }}
            onPointerMove={(e) => {
              if (drag.current?.id === e.pointerId)
                setView({ zoom, x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })
            }}
            onLostPointerCapture={() => {
              drag.current = null
            }}
            style={{
              visibility: ready ? 'visible' : 'hidden',
              cursor: dx || dy ? undefined : (view ? fit : 1) < zoom ? 'zoom-out' : 'zoom-in',
              transform:
                'translate(-50%, -50%) translate(' + x + 'px, ' + y + 'px) scale(' + zoom + ')',
            }}
          />
        )}
      </div>
      <div className="feedback-stack" ref={setViewer} />
      <div role="status" className="viewer-feedback" data-error={notice?.error}>
        {busy ? <LoaderCircle aria-label="正在处理" size={16} className="spin" /> : notice?.text}
      </div>
    </dialog>
  )
}
