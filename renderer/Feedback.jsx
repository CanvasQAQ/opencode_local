import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { CircleAlert, CircleCheck, Download, X } from 'lucide-react'
import labels from '../desktop/reminders.cjs'
import './feedback.css'

const Feedback = createContext(null)
export const useFeedback = () => useContext(Feedback)
const icons = {
  downloading: Download,
  saved: CircleCheck,
  failed: CircleAlert,
}

function bytes(value) {
  if (value < 1024) return value + ' B'
  if (value < 1024 ** 2) return (value / 1024).toFixed(1) + ' KB'
  return (value / 1024 ** 2).toFixed(1) + ' MB'
}

function FeedbackItem({ item }) {
  const { id, kind, name, close, error, received, total } = item
  const downloading = kind === 'downloading'
  const Icon = icons[kind]
  const label = downloading ? '正在下载' : kind === 'saved' ? '已下载' : labels[kind]
  useEffect(() => {
    if (downloading) return
    void window.desktop.remind(id, kind)
    // Keep feedback available when returning from another app, including when
    // the OS has silenced notifications.
    let timer
    const pause = () => clearTimeout(timer)
    const start = () => {
      pause()
      timer = setTimeout(close, error ? 10000 : 5500)
    }
    if (document.hasFocus()) start()
    window.addEventListener('focus', start)
    window.addEventListener('blur', pause)
    return () => {
      pause()
      window.removeEventListener('focus', start)
      window.removeEventListener('blur', pause)
      void window.desktop.remind(id, null)
    }
  }, [id, kind, close, error])
  return (
    <div className="feedback row" data-kind={kind}>
      <Icon size={16} aria-hidden="true" />
      <div className="feedback-content" role={error ? 'alert' : 'status'}>
        <div className="row">
          <span title={name}>
            {label} <bdi>{name}</bdi>
          </span>
          {received > 0 && (
            <small>{total ? Math.floor((received * 100) / total) + '%' : bytes(received)}</small>
          )}
        </div>
        {downloading && (
          <progress aria-label="下载进度" max={total || 1} value={total ? received : undefined} />
        )}
        {error && <div className="error">{error}</div>}
      </div>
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
        task.replace({ name: result.name || name, kind: 'saved' })
      } catch (error) {
        task.replace({ name, kind: 'failed', error: error.message || '请重试' })
      }
    }
    return { download }
  }, [])
  return (
    <Feedback.Provider value={feedback}>
      {children}
      <div className="feedback-stack">
        {items.map((item) => (
          <FeedbackItem key={item.id} item={item} />
        ))}
      </div>
    </Feedback.Provider>
  )
}
