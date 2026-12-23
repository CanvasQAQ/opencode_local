import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Archive,
  ArchiveRestore,
  AtSign,
  Bot,
  ChevronRight,
  Copy,
  GitFork,
  LoaderCircle,
  Pencil,
  Settings2,
  Trash2,
} from 'lucide-react'
import ContextMenu from './ContextMenu'
import { matchesSession, sessionTree } from './sessions.mjs'

export function SessionList({ data, archive, query, current, open, context, prefetch }) {
  const [expanded, expand] = useState(new Set())
  const timer = useRef()
  const [limit, showMore] = useState(16)
  const all = sessionTree(data, archive, query)
  const roots = all.filter(
    (node, i) =>
      i < limit ||
      node.running ||
      node.waiting ||
      node.childWaiting ||
      node.childRunning ||
      data.unread?.has(node.session.id) ||
      data.failed?.has(node.session.id) ||
      node.session.id === current ||
      expanded.has(node.session.id),
  )
  useEffect(() => () => clearTimeout(timer.current), [])
  function warm(id) {
    clearTimeout(timer.current)
    if (id !== current) timer.current = setTimeout(() => prefetch?.(id), 220)
  }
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
          onContextMenu={(e) => context?.(e, s)}
        >
          <button
            className="sessionLink"
            data-ancestor={query && !matchesSession(s, query) ? true : undefined}
            title={title + '\n' + s.id}
            aria-label={title}
            aria-current={current === s.id ? 'page' : undefined}
            onKeyDown={(e) => {
              if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) context?.(e, s)
            }}
            onMouseEnter={() => warm(s.id)}
            onMouseLeave={() => clearTimeout(timer.current)}
            onFocus={() => warm(s.id)}
            onBlur={() => clearTimeout(timer.current)}
            onClick={() => {
              clearTimeout(timer.current)
              open(s.id)
            }}
          >
            {s.parentID && <Bot size={14} aria-label="子会话" />}
            <span>{title}</span>
            {!s.local && data.drafted?.has(s.id) && current !== s.id && (
              <Pencil size={12} aria-label="有草稿" />
            )}
            {waiting ? (
              <b className="attention" title="有待处理请求">
                !
              </b>
            ) : running ? (
              <LoaderCircle aria-label="运行中" size={13} className="spin" />
            ) : data.failed?.has(s.id) ? (
              <b className="attention" title="执行失败">
                !
              </b>
            ) : data.unread?.has(s.id) ? (
              <i className="dot new" aria-label="未读" />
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
        <>
          <ul>{roots.map(row)}</ul>
          {roots.length < all.length && (
            <button className="moreSessions" onClick={() => showMore((n) => n + 40)}>
              更多会话 ({all.length - roots.length})
            </button>
          )}
        </>
      ) : (
        <small>{!data.ready ? '正在读取…' : query ? '无匹配会话' : '暂无会话'}</small>
      )}
    </div>
  )
}

export function SessionContext({
  target,
  session,
  close,
  copy,
  insert,
  run,
  online,
  busy,
  actions,
}) {
  const { id, title, time } = session
  const [renaming, rename] = useState(target.rename)
  const [saving, save] = useState(false)
  if (renaming)
    return (
      <ContextMenu key="rename" target={target} close={close} label="重命名会话">
        <form
          className="rename"
          onSubmit={async (e) => {
            e.preventDefault()
            const name = e.currentTarget.elements.title.value.trim()
            if (!name || saving || !online) return
            save(true)
            if (await run('rename', name)) close()
            else save(false)
          }}
        >
          <Input autoFocus name="title" aria-label="会话名称" defaultValue={title} required />
          <Button type="submit" disabled={!online || saving} variant="neutral" size="sm">
            保存
          </Button>
        </form>
      </ContextMenu>
    )
  return (
    <ContextMenu target={target} close={close} label="会话快捷操作">
      {!target.top && (
        <b className="contextTitle" title={id}>
          {title || id}
        </b>
      )}
      <button
        title={id}
        onClick={() => {
          copy(id)
          close()
        }}
      >
        <Copy size={14} />
        复制会话 ID
      </button>
      {insert && (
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
      {actions}
      <hr />
      {[
        [Pencil, '重命名', 'rename'],
        [GitFork, '分叉会话', 'fork'],
        [Settings2, '压缩上下文', 'summarize'],
        time?.archived ? [ArchiveRestore, '恢复会话', 'archive'] : [Archive, '归档会话', 'archive'],
        [Trash2, '删除会话', 'delete'],
      ].map(([Glyph, label, name]) => (
        <button
          key={name}
          className={name === 'delete' ? 'error' : undefined}
          disabled={!online || (busy && name !== 'rename')}
          onClick={() => {
            if (name === 'rename') return rename(true)
            close()
            run(name)
          }}
        >
          <Glyph size={15} />
          {label}
        </button>
      ))}
    </ContextMenu>
  )
}
