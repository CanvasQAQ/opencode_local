import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleAlert, CircleCheck, Download, FolderOpen, X } from 'lucide-react'
import labels from '../desktop/reminders.cjs'
import './feedback.css'

const Feedback = createContext(null)
export const useFeedback = () => useContext(Feedback)
const NoticeHost = createContext(null)

// Place project, plugin and download notices in a single stack.
export function Notice({ className = '', ...props }) {
  const host = useContext(NoticeHost)
  return host && createPortal(<div className={'notice ' + className} {...props} />, host)
}

const icons = {
  downloading: Download,
  saved: CircleCheck,
  failed: CircleAlert,
}

function bytes(value) {
  if (value < 1024) return value + ' B'
  if (value < 1024 ** 2) return (value / 1024).toFixed(1) + ' KB'
  if (value >= 1024 ** 3) return (value / 1024 ** 3).toFixed(2) + ' GB'
  return (value / 1024 ** 2).toFixed(1) + ' MB'
}

function FeedbackItem({ item }) {
  const { id, kind, name, close, error, received, total, revealId } = item
  const [hovered, hover] = useState(false)
  const [focused, focus] = useState(false)
  const [revealError, setRevealError] = useState('')
  const downloading = kind === 'downloading'
  const Icon = icons[kind]
  const label = downloading ? '正在下载' : kind === 'saved' ? '已下载' : labels[kind]
  useEffect(() => {
    if (downloading) return
    void window.desktop.remind(id, kind)
    return () => void window.desktop.remind(id, null)
  }, [id, kind, downloading])
  useEffect(() => {
    if (downloading || hovered || focused) return
    // Keep feedback available when returning from another app, including when
    // the OS has silenced notifications.
    let timer
    const pause = () => clearTimeout(timer)
    const start = () => {
      pause()
      timer = setTimeout(close, error || revealError ? 10000 : 8000)
    }
    if (document.hasFocus()) start()
    window.addEventListener('focus', start)
    window.addEventListener('blur', pause)
    return () => {
      pause()
      window.removeEventListener('focus', start)
      window.removeEventListener('blur', pause)
    }
  }, [downloading, close, error, revealError, hovered, focused])

  async function reveal() {
    const result = await window.desktop.revealDownload(revealId).catch(() => null)
    if (result?.ok) close()
    else setRevealError(result?.error || '无法打开文件所在位置')
  }

  return (
    <div
      className="feedback row"
      data-kind={kind}
      onMouseEnter={() => hover(true)}
      onMouseLeave={() => hover(false)}
      onFocus={() => focus(true)}
      onBlur={() => focus(false)}
    >
      <Icon size={17} aria-hidden="true" />
      <div className="feedback-content" role={error || revealError ? 'alert' : 'status'}>
        <div className="row">
          <span title={name}>
            {label} <bdi>{name}</bdi>
          </span>
          {received != null && (
            <small>
              {total ? bytes(received) + ' / ' + bytes(total) : '已接收 ' + bytes(received)}
            </small>
          )}
        </div>
        {downloading && total && (
          <div className="row transfer">
            <progress aria-label="下载进度" max={total} value={received} />
            <strong>{Math.floor((received * 100) / total)}%</strong>
          </div>
        )}
        {(error || revealError) && <div className="error">{error || revealError}</div>}
      </div>
      {revealId && (
        <button
          className="reveal"
          onClick={reveal}
          title={navigator.platform.startsWith('Mac') ? '在访达中显示' : '在文件资源管理器中显示'}
        >
          <FolderOpen size={15} aria-hidden="true" />
          显示位置
        </button>
      )}
      {!downloading && (
        <button className="icon" aria-label="关闭提醒" onClick={close}>
          <X size={14} />
        </button>
      )}
    </div>
  )
}

export function FeedbackProvider({ children }) {
  const [items, setItems] = useState([])
  const [host, setHost] = useState(null)
  const [viewer, setViewer] = useState(null)
  const feedback = useMemo(() => {
    function show(value) {
      const id = crypto.randomUUID()
      const close = () => setItems((list) => list.filter((item) => item.id !== id))
      function replace(data) {
        const entry = { ...data, id, close }
        setItems((list) => {
          if (data.kind === 'downloading' && list.some((item) => item.id === id))
            return list.map((item) => (item.id === id ? entry : item))
          const next = [...list.filter((item) => item.id !== id), entry]
          const done = next.filter((item) => item.kind !== 'downloading')
          return done.length > 4 ? next.filter((item) => item !== done[0]) : next
        })
      }
      replace(value)
      return { close, replace }
    }
    async function download(name, run) {
      const loading = { name, kind: 'downloading' }
      const task = show(loading)
      try {
        const result = await run((progress) => task.replace({ ...loading, ...progress }))
        if (result?.canceled) return task.close()
        if (!result?.saved) throw Error(result?.error || '请检查连接和保存位置')
        task.replace({ name: result.name || name, kind: 'saved', revealId: result.revealId })
      } catch (error) {
        task.replace({ name, kind: 'failed', error: error.message || '请重试' })
      }
    }
    return { download, setViewer }
  }, [])
  const downloads = items.map((item) => <FeedbackItem key={item.id} item={item} />)
  return (
    <Feedback.Provider value={feedback}>
      <NoticeHost.Provider value={host}>{children}</NoticeHost.Provider>
      <div className="feedback-stack">
        <div className="notice-list" ref={setHost} />
        {viewer ? createPortal(downloads, viewer) : downloads}
      </div>
    </Feedback.Provider>
  )
}
