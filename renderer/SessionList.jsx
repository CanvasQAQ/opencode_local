import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Archive,
  ArchiveRestore,
  AtSign,
  Bot,
  ChevronRight,
  CircleAlert,
  Copy,
  Ellipsis,
  GitFork,
  Pencil,
  Settings2,
  Trash2,
} from 'lucide-react'
import ContextMenu from './ContextMenu'
import { sessionTime, visibleRoots } from './sessions.mjs'
import { cliEngine, defaultEngine } from '../desktop/engines.cjs'
import { EngineMark } from './EngineIcon'

const pageSize = 30

export function SessionList({
  project,
  sessions,
  recent,
  now,
  filtering,
  expandMatches,
  current,
  open,
  context,
  prefetch,
}) {
  const { expandedSessions: expanded } = project
  const [resultsLimit, showResults] = useState(pageSize)
  const timer = useRef()
  const list = useRef()
  const focusAfterResize = useRef()
  const limit = filtering ? resultsLimit : (project.sessionExtra ?? 0)
  const roots = filtering
    ? sessions.slice(0, limit)
    : visibleRoots(sessions, expanded, recent, limit)
  const remaining = sessions.length - roots.length
  const data = project.d
  const reveal = current && current !== project.hiddenSelection && !expandMatches
  const currentBranch = reveal && roots.find((node) => node.childSelected)

  useEffect(() => () => clearTimeout(timer.current), [])
  function warm(id) {
    clearTimeout(timer.current)
    if (id !== current) timer.current = setTimeout(() => prefetch?.(id), 220)
  }
  useLayoutEffect(() => {
    // Keep the revealed path open when navigating away from a child.
    let branch = currentBranch
    while (branch) {
      expanded.add(branch.session.id)
      branch = branch.children.find((child) => child.childSelected)
    }
  }, [currentBranch, expanded])
  function toggle(node, show) {
    const id = node.session.id
    if (show) {
      expanded.delete(id)
      if (node.childSelected) project.hiddenSelection = current
    } else expanded.add(id)
    project.host.desk.changed()
  }
  function resize(event, next) {
    if (!next) {
      focusAfterResize.current = '.moreSessions'
    } else if (event.detail === 0) {
      const shown = new Set(roots)
      let first = sessions.find((node) => !shown.has(node))
      while (first && !first.matches) first = first.children[0]
      if (first)
        focusAfterResize.current = '[data-session-id="' + CSS.escape(first.session.id) + '"]'
    }
    if (filtering) return showResults(next)
    project.sessionExtra = next
    project.host.desk.changed()
  }
  useLayoutEffect(() => {
    if (!focusAfterResize.current) return
    const target = list.current.querySelector(focusAfterResize.current)
    focusAfterResize.current = null
    target?.focus({ preventScroll: true })
    if (!limit) list.current.scrollIntoView({ block: 'start' })
    else target?.scrollIntoView({ block: 'nearest' })
  }, [limit])
  function row(node) {
    const { session: s, children } = node
    const engine = cliEngine(s.id) || defaultEngine
    const title = s.title || '未命名会话'
    const show = expandMatches || expanded.has(s.id) || !!(reveal && node.childSelected)
    const waiting = node.waiting || (!show && node.childWaiting)
    const running = node.running || (!show && node.childRunning)
    const failed = node.failed || (!show && node.childFailed)
    const unread = node.unread || (!show && node.childUnread)
    const drafted = (!s.local && node.drafted && !node.selected) || (!show && node.childDrafted)
    const alert = waiting ? '有待处理请求' : failed ? '执行失败' : ''
    const state = alert || (running ? '运行中' : unread ? '未读' : '')
    const time = sessionTime(node.updated, now)
    const description = [engine.label, s.parentID && '子会话', drafted && '有草稿', state, time]
      .filter(Boolean)
      .join('，')
    const canManage = context && !s.local && data.ready
    return (
      <li key={s.id}>
        <div
          className={
            'sessionRow' + (node.selected || (!show && node.childSelected) ? ' selected' : '')
          }
          onContextMenu={(e) => context?.(e, s)}
        >
          {!!children.length && (
            <button
              type="button"
              className="branch"
              aria-expanded={show}
              aria-label={title + ' 的子会话 (' + children.length + ')'}
              title={children.length + ' 个子会话'}
              disabled={expandMatches}
              onClick={() => toggle(node, show)}
            >
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          )}
          <button
            className="sessionLink"
            data-session-id={s.id}
            data-engine={engine.value}
            data-ancestor={!node.matches || undefined}
            title={[title, drafted && '有草稿', state, s.id].filter(Boolean).join('\n')}
            aria-label={title}
            aria-description={description || undefined}
            aria-current={node.selected ? 'page' : undefined}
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
            {s.parentID ? (
              <Bot size={14} aria-label="子会话" />
            ) : (
              <EngineMark engine={engine} decorative />
            )}
            <span>{title}</span>
            {alert && <CircleAlert className="attention" size={14} aria-label={alert} />}
            {time && <time dateTime={new Date(node.updated).toISOString()}>{time}</time>}
          </button>
          {canManage && (
            <button
              type="button"
              className="sessionMenu"
              aria-label={title + ' 的会话操作'}
              aria-haspopup="dialog"
              title="会话操作"
              onClick={(e) => {
                // A hover-only trigger may be hidden by the time the dialog closes.
                e.currentTarget
                  .closest('.sessionRow')
                  .querySelector('.sessionLink')
                  .focus({ preventScroll: true })
                context(e, s)
              }}
            >
              <Ellipsis size={15} aria-hidden="true" />
            </button>
          )}
        </div>
        {!!children.length && show && <ul>{children.map(row)}</ul>}
      </li>
    )
  }
  return (
    <div className="sessions" role="group" aria-label="会话列表" ref={list}>
      {roots.length ? (
        <>
          <ul>{roots.map(row)}</ul>
          <div className="sessionPages">
            {remaining > 0 && (
              <button className="moreSessions" onClick={(e) => resize(e, limit + pageSize)}>
                更多会话 ({remaining})
              </button>
            )}
            {!filtering && limit > 0 && sessions.length > recent + 1 && (
              <button className="lessSessions" onClick={(e) => resize(e, 0)}>
                收起
              </button>
            )}
          </div>
        </>
      ) : (
        <small>{!data.ready ? '正在读取…' : expandMatches ? '无匹配会话' : '暂无会话'}</small>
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
  const cli = cliEngine(id)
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
          <Input
            autoFocus
            name="title"
            aria-label="会话名称"
            defaultValue={title}
            maxLength={cli ? 512 : undefined}
            required
          />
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
      {(cli
        ? [
            [Pencil, '重命名', 'rename'],
            [Trash2, '移除本地会话', 'delete'],
          ]
        : [
            [Pencil, '重命名', 'rename'],
            [GitFork, '分叉会话', 'fork'],
            [Settings2, '压缩上下文', 'summarize'],
            time?.archived
              ? [ArchiveRestore, '恢复会话', 'archive']
              : [Archive, '归档会话', 'archive'],
            [Trash2, '删除会话', 'delete'],
          ]
      ).map(([Glyph, label, name]) => (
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
