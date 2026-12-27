import { memo, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import {
  Archive,
  ArrowUp,
  ArrowDown,
  Copy,
  Ellipsis,
  SquareTerminal,
  Unplug,
  Folder,
  FolderOpen,
  FolderMinus,
  ChevronRight,
  FolderPlus,
  Search,
  SquarePen,
  X,
  CircleAlert,
  LoaderCircle,
  Mail,
} from 'lucide-react'
import ContextMenu from './ContextMenu'
import ProjectName from './ProjectName'
import { projectLabels, projectKey, orderedProjects } from './projects.mjs'
import Settings from './Settings'
import { Icon } from './Messages'
import { SessionList } from './SessionList'
import { sessionActivity, sessionQuery, sessionTree } from './sessions.mjs'
import { cliEngine } from '../desktop/engines.cjs'
import './sidebar.css'

const filters = [
  ['waiting', '待处理', CircleAlert],
  ['running', '运行中', LoaderCircle],
  ['unread', '未读', Mail],
]
function newSession(project) {
  const { host, directory } = project
  host.desk.select(host, directory, '')
  requestAnimationFrame(() => document.querySelector('footer.page textarea')?.focus())
}
function Toggle({ name, open, change }) {
  const Glyph = open ? FolderOpen : Folder
  if (!change)
    return (
      <span className="treeToggle">
        <Glyph size={17} aria-hidden="true" />
      </span>
    )
  return (
    <button
      className="treeToggle"
      aria-label={(open ? '折叠 ' : '展开 ') + name}
      aria-expanded={open}
      onClick={change}
    >
      <Glyph size={17} aria-hidden="true" />
      <ChevronRight size={15} aria-hidden="true" />
    </button>
  )
}
function Summary({ items }) {
  const state = filters.find(([key]) => items.some((item) => item === key))
  if (!state) return null
  const [key, title, Glyph] = state
  return (
    <span className={'row summary ' + key} title={title}>
      <Glyph size={12} />
      {items.length}
    </span>
  )
}

function ProjectMenu({ desk, target, close }) {
  const { project } = target
  const { host, directory } = project
  const key = projectKey(project)
  const index = desk.order.indexOf(key)
  function move(amount) {
    const rows = [...desk.order]
    rows.splice(index, 1)
    rows.splice(index + amount, 0, key)
    desk.order = rows
    void desk.preference('order', rows)
    desk.changed()
  }
  const item = (name, Glyph, action, disabled = false) => (
    <button
      disabled={disabled}
      onClick={() => {
        close()
        action()
      }}
    >
      <Glyph size={15} />
      {name}
    </button>
  )
  return (
    <ContextMenu label="项目操作" target={target} close={close}>
      {item('新建会话', SquarePen, () => newSession(project))}
      {item('在终端中打开', SquareTerminal, () => {
        desk.terminal = project
        desk.select(host, directory)
      })}
      {item('复制路径', Copy, () =>
        navigator.clipboard
          .writeText(directory)
          .catch(() => project.report('无法复制路径 ' + directory)),
      )}
      {desk.order.length > 1 && (
        <>
          <hr />
          {item('上移项目', ArrowUp, () => move(-1), index <= 0)}
          {item('下移项目', ArrowDown, () => move(1), index === desk.order.length - 1)}
        </>
      )}
      <hr />
      {item('管理连接', Unplug, () => desk.showSettings('hosts', host.id))}
      {item('移除项目', FolderMinus, () => host.remove(directory))}
    </ContextMenu>
  )
}

function useSessionCapacity(view) {
  const [capacity, setCapacity] = useState(1)
  useLayoutEffect(() => {
    const el = view.current
    const style = getComputedStyle(el)
    const step = parseFloat(style.getPropertyValue('--session-step'))
    const measure = () => {
      const height = el.clientHeight - parseFloat(style.paddingBottom)
      // Reserve space for the project header and the history control.
      setCapacity(Math.max(1, Math.floor(height / step) - 2))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [view])
  return capacity
}

// A single clock for every project, including after resuming the desktop.
function useActivityClock() {
  const [, refresh] = useReducer((tick) => tick + 1, 0)
  useEffect(() => {
    const timer = setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return Date.now()
}

// Avoid rebuilding the project tree during high-frequency streaming renders.
const Tree = memo(function Tree({ desk, archive, query, context, open }) {
  const view = useRef()
  const capacity = useSessionCapacity(view)
  const now = useActivityClock()
  const [focus, filter] = useState('')
  const { folded } = desk
  const active = desk.active
  const activeProject = active.projects.get(active.ctx.directory)
  const counts = { waiting: 0, running: 0, unread: 0 }
  const groups = []
  const term = query.trim()
  const filtering = !!(term || focus || archive)
  const [menu, showMenu] = useState(null)
  function options(e, project) {
    e.preventDefault()
    if (e.type === 'click')
      e.currentTarget.closest('.item').querySelector('.treeName').focus({ preventScroll: true })
    const box = e.currentTarget.getBoundingClientRect()
    const pointer = e.type === 'contextmenu' && e.clientX
    showMenu({
      project,
      x: pointer ? e.clientX : box.left,
      y: pointer ? e.clientY : box.bottom + 4,
    })
  }
  for (const row of projectLabels(orderedProjects(desk))) {
    const p = row.project
    if (archive && p !== activeProject) continue
    const { d, cli, directory: dir } = p
    const openCode = d.ready || d.session.length ? d.session : d.cached
    // A combined view only. Keep the OpenCode reducer, cache reconciliation,
    // session references and plugin APIs scoped to their native sessions.
    const catalog = cli.sessions.size ? [...openCode, ...cli.sessions.values()] : openCode
    const activity = cli.sessions.size
      ? {
          ...d,
          session_status: { ...d.session_status, ...cli.d.session_status },
          unread: new Set([...d.unread, ...cli.d.unread]),
          failed: new Set([...d.failed, ...cli.d.failed]),
        }
      : d
    const missing = new Set(d.drafted)
    if (missing.size) for (const s of catalog) missing.delete(s.id)
    const rows = missing.size
      ? [
          ...Array.from(missing, (id) => ({
            id,
            title: cliEngine(id)?.draft === id ? '新会话草稿' : '本地草稿 · ' + id.slice(-8),
            local: true,
          })),
          ...catalog,
        ]
      : catalog
    const items = []
    for (const s of rows) {
      if (!s.time?.archived) {
        const state = sessionActivity(activity, s.id)
        if (state) {
          counts[state]++
          items.push(state)
        }
      }
    }
    const search = sessionQuery(term, row.address, dir)
    const unfolded = filtering || !folded.has(projectKey(p))
    const sessions = unfolded
      ? sessionTree({ ...activity, session: rows }, archive, search, {
          filter: !archive && focus,
          current: p === activeProject ? active.ctx.sessionID : undefined,
        })
      : []
    if ((search || (!archive && focus)) && !sessions.length) continue
    groups.push({ ...row, sessions, items, unfolded, search })
  }
  // A single open project can use the entire list. Leave room for its neighbours otherwise.
  const recent =
    groups.filter((group) => group.sessions.length).length > 1 ? Math.ceil(capacity / 2) : capacity
  useLayoutEffect(() => {
    const el = view.current
    el.scrollTop = filtering ? 0 : desk.sidebarScroll || 0
    return () => {
      if (!filtering) desk.sidebarScroll = el.scrollTop
    }
  }, [filtering, desk])
  useLayoutEffect(() => {
    if (!filtering) {
      const selected = view.current.querySelector('[aria-current=page], .activeProject:only-child')
      if (selected) selected.scrollIntoView({ block: 'nearest' })
    }
  }, [active, active.ctx.directory, active.ctx.sessionID, filtering])
  return (
    <>
      {!archive && (focus || Object.values(counts).some(Boolean)) && (
        <div className="row activity">
          {filters.map(
            ([key, title, Glyph]) =>
              (!!counts[key] || focus === key) && (
                <button
                  type="button"
                  key={key}
                  aria-pressed={focus === key}
                  aria-label={title + ' ' + counts[key]}
                  title={title}
                  onClick={() => filter(focus === key ? '' : key)}
                >
                  <Glyph size={13} />
                  {title} {counts[key]}
                </button>
              ),
          )}
        </div>
      )}
      <div className="projects" ref={view}>
        {groups.map((row) => {
          const { project: p, name, detail, search, sessions, items, unfolded } = row
          const { host: h } = p
          const key = projectKey(p)
          const selected = p === activeProject
          const label = name + (detail ? ' ' + detail : '')
          const connecting = ['connecting', 'reconnecting', 'starting', 'restarting'].includes(
            h.status.phase,
          )
          return (
            <section
              key={key}
              className="projectGroup"
              data-host={h.id}
              data-directory={p.directory}
              aria-label={label}
            >
              <ProjectName
                row={row}
                className={'row item ' + (selected ? 'activeProject' : '')}
                onContextMenu={(e) => options(e, p)}
              >
                <Toggle
                  name={label}
                  open={unfolded}
                  change={filtering ? null : () => desk.toggle(key)}
                />
                <button
                  className="treeName"
                  aria-current={selected ? 'location' : undefined}
                  aria-description={p.directory + ' · ' + row.address}
                  onKeyDown={(e) => {
                    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) options(e, p)
                  }}
                  onClick={() => {
                    desk.select(h, p.directory)
                    if (focus) filter('')
                  }}
                >
                  <span>{name}</span>
                  {detail && <small>{detail}</small>}
                </button>
                {!unfolded && <Summary items={items} />}
                {connecting && !selected && h.ctx.directory === p.directory ? (
                  <LoaderCircle className="spin" size={13} aria-label="正在连接" />
                ) : (
                  (p.error || h.status.error) &&
                  !p.online && (
                    <CircleAlert size={14} className="attention" aria-label="项目连接失败" />
                  )
                )}
                <div className="projectActions">
                  <Icon
                    title="项目操作"
                    icon={Ellipsis}
                    aria-haspopup="dialog"
                    onClick={(e) => options(e, p)}
                  />
                  {!filtering && (
                    <Icon
                      title="新建会话"
                      aria-label={'在 ' + label + ' 中新建会话'}
                      icon={SquarePen}
                      onClick={() => newSession(p)}
                    />
                  )}
                </div>
              </ProjectName>
              {unfolded &&
                (p.d.ready || sessions.length > 0 || (selected && h.status.phase === 'online')) && (
                  <SessionList
                    project={p}
                    sessions={sessions}
                    recent={recent}
                    now={now}
                    filtering={filtering}
                    expandMatches={!!(search || (!archive && focus))}
                    current={selected ? h.ctx.sessionID : null}
                    context={selected ? context : undefined}
                    prefetch={(id) => {
                      if (!cliEngine(id) && p.online && p.d.ready && !p.d.coverage.has(id))
                        void p.history.load(id, { prefetch: true })
                    }}
                    open={(id) => {
                      if (selected) open(id)
                      else desk.select(h, p.directory, id)
                      if (focus) filter('')
                    }}
                  />
                )}
            </section>
          )
        })}
        {menu && !menu.project.closed && (
          <ProjectMenu desk={desk} target={menu} close={() => showMenu(null)} />
        )}
        {!groups.length && filtering && <small>无匹配会话</small>}
      </div>
    </>
  )
})
export default function Sidebar({ host, onTheme, controls, add, list, search }) {
  const { desk, status } = host
  const shortcut = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+'
  const [query, setQuery] = useState('')
  const online = status.phase === 'online'
  const archive = !!list?.archive
  const value = list?.query ?? query
  const filter = list?.filter || setQuery
  const sidebar = useRef()
  function navigate(e) {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
    const input = search.current
    if (!input || (input !== e.target && !e.target.matches('.sessionLink'))) return
    if (e.key === 'Escape') {
      filter('')
      input.focus()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
    const rows = [...sidebar.current.querySelectorAll('.sessionLink:not([data-ancestor])')]
    if (e.key === 'Enter') {
      if (e.target === input && value.trim()) rows[0]?.click()
      return
    }
    e.preventDefault()
    const index = rows.indexOf(e.target)
    if (e.key === 'ArrowDown') (rows[index + 1] || input).focus()
    else (index < 0 ? rows.at(-1) : rows[index - 1] || input)?.focus()
  }
  return (
    <aside className="sidebar" ref={sidebar} onKeyDown={navigate}>
      <button
        type="button"
        className="newChat"
        onClick={list?.create || (() => desk.pick(host, ''))}
        aria-label="新建会话"
        aria-keyshortcuts="Meta+N Control+N"
      >
        <SquarePen size={16} />
        新建会话
        <div className="spacer" />
        <kbd>{shortcut}N</kbd>
      </button>
      {!!desk.order.length && (
        <div className="search row">
          <Search size={16} />
          <input
            ref={search}
            aria-label="搜索会话"
            placeholder="搜索项目或会话"
            aria-keyshortcuts="Meta+K Control+K"
            value={value}
            onChange={(e) => filter(e.target.value)}
          />
          {!value && <kbd>{shortcut}K</kbd>}
          {value && (
            <Icon
              title="清空搜索"
              icon={X}
              onClick={() => {
                filter('')
                search.current.focus()
              }}
            />
          )}
        </div>
      )}
      <div className="row sectionTitle">
        <small>{archive ? '已归档' : '项目'}</small>
        <div className="spacer" />
        {list && (
          <Icon
            icon={Archive}
            title="已归档"
            active={archive}
            disabled={!online}
            onClick={list.toggleArchive}
          />
        )}
        <Icon icon={FolderPlus} title="添加项目" onClick={add} />
      </div>
      <Tree
        desk={desk}
        revision={desk.version()}
        archive={archive}
        query={value}
        context={list?.showContext}
        open={list?.open}
      />
      {list?.extras}
      <div className="row foot">
        <Settings desk={desk} onTheme={onTheme} />
        {controls}
      </div>
    </aside>
  )
}
