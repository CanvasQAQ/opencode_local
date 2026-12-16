import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AtSign, Bot, ChevronRight, Copy, LoaderCircle } from 'lucide-react'
import { sessionTree } from './sessions.mjs'

export function SessionList({ data, archive, query, current, open, context }) {
  const [expanded, expand] = useState(new Set())
  const roots = sessionTree(data, archive, query)
  const selected = data.session.find((s) => s.id === current)
  useEffect(() => {
    if (!selected?.parentID) return
    const parents = new Map(data.session.map((s) => [s.id, s.parentID]))
    const path = new Set()
    for (let id = selected.parentID; id && !path.has(id); id = parents.get(id)) path.add(id)
    expand((old) => new Set([...old, ...path]))
  }, [current, selected?.parentID])
  function toggle(id) {
    const next = new Set(expanded)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    expand(next)
  }
  function row(node) {
    const { session: s, children } = node
    const title = s.title || '未命名会话'
    const show = !!query.trim() || expanded.has(s.id)
    const waiting = node.waiting || (!show && node.childWaiting)
    const running = node.running || (!show && node.childRunning)
    return (
      <li key={s.id}>
        <div
          className={'sessionRow' + (current === s.id ? ' selected' : '')}
          onContextMenu={(e) => context(e, s)}
        >
          <button
            className="sessionLink"
            title={title + '\n' + s.id}
            aria-label={title}
            aria-current={current === s.id ? 'page' : undefined}
            onKeyDown={(e) => {
              if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) context(e, s)
            }}
            onClick={() => open(s.id)}
          >
            {s.parentID && <Bot size={14} aria-label="子会话" />}
            <span>{title}</span>
            {waiting ? (
              <b className="attention" title="有待处理请求">
                !
              </b>
            ) : running ? (
              <LoaderCircle aria-label="运行中" size={13} className="spin" />
            ) : null}
          </button>
          {!!children.length && (
            <button
              className="branch"
              aria-expanded={show}
              aria-label={title + ' 的子会话 (' + children.length + ')'}
              disabled={!!query.trim()}
              onClick={() => toggle(s.id)}
            >
              {children.length}
              <ChevronRight size={13} />
            </button>
          )}
        </div>
        {!!children.length && show && <ul>{children.map(row)}</ul>}
      </li>
    )
  }
  return (
    <div className="sessions" aria-label="会话列表">
      {roots.length ? (
        <ul>{roots.map(row)}</ul>
      ) : (
        <small>{!data.ready ? '正在读取…' : query ? '无匹配会话' : '暂无会话'}</small>
      )}
    </div>
  )
}

export function SessionContext({ target, close, copy, insert, current }) {
  const ref = useRef()
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    dialog.style.left = Math.max(6, Math.min(target.x, innerWidth - dialog.offsetWidth - 6)) + 'px'
    dialog.style.top = Math.max(6, Math.min(target.y, innerHeight - dialog.offsetHeight - 6)) + 'px'
    return () => dialog.close()
  }, [target])
  const { id } = target.session
  return (
    <dialog
      ref={ref}
      aria-label="会话快捷操作"
      className="sessionContext"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div>
        <code title={id}>{id}</code>
        <button
          onClick={() => {
            copy(id)
            close()
          }}
        >
          <Copy size={14} />
          复制会话 ID
        </button>
        {current !== id && (
          <button
            onClick={() => {
              close()
              insert(id)
            }}
          >
            <AtSign size={14} />
            引用到当前对话
          </button>
        )}
      </div>
    </dialog>
  )
}
