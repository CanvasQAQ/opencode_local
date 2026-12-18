import { useEffect, useState } from 'react'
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
