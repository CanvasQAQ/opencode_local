import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Puzzle,
  ChartColumn,
  File,
  Download,
  Languages,
  Star,
  Pencil,
  PanelRight,
  Terminal,
  Bell,
  Copy,
  BookOpen,
  X,
} from 'lucide-react'
import { usePlugin } from './Plugins'
import { Notice } from './Feedback'
import { CommandPalette, PluginSettings, Modal } from './PluginManager'
import ContextMenu from './ContextMenu'
import { dataRequest, matches, messageInfo, permissionInfo, sessionInfo } from './plugin-api.mjs'
import { startWorker, statusSource } from './plugin-runtime.mjs'
import './plugin-surfaces.css'

const icons = new Map(
  Object.entries({
    puzzle: Puzzle,
    chart: ChartColumn,
    file: File,
    download: Download,
    languages: Languages,
    star: Star,
    pencil: Pencil,
    panel: PanelRight,
    terminal: Terminal,
    bell: Bell,
    copy: Copy,
    book: BookOpen,
  }),
)

function useWorkers(host, plugins, reloads, source) {
  const workers = useRef(new Map())
  const { d, id, profileID, directory, api } = host.current
  const route = api?.route
  useLayoutEffect(() => {
    const running = workers.current
    return () => {
      for (const w of running.values()) w.stop()
      running.clear()
    }
  }, [profileID, directory, route])
  useLayoutEffect(() => {
    const running = workers.current
    for (const [digest, worker] of running) {
      if (!plugins.some((p) => p.digest === digest && worker.reload === reloads[p.id])) {
        worker.stop()
        running.delete(digest)
      }
    }
    for (const p of plugins) {
      if (p.runtime !== 'worker') continue
      if (running.has(p.digest)) {
        running.get(p.digest).refreshHost()
        continue
      }
      try {
        running.set(p.digest, { ...startWorker(p, host, source), reload: reloads[p.id] })
      } catch (e) {
        host.current.report(p.name + ' · ' + e.message)
      }
    }
  }, [plugins, reloads, profileID, directory, route])
  useLayoutEffect(() => {
    for (const w of workers.current.values()) w.sessionChanged(sessionInfo(host.current.current))
  }, [id, !!host.current.current])
  useLayoutEffect(() => {
    const idle = new Set()
    const messages = new Map()
    function emit(name, value) {
      for (const w of workers.current.values()) w.event(name, value)
    }
    function complete(m) {
      if (messages.delete(m.id)) emit('message.received', messageInfo(d, m))
    }
    d.pluginEvent = ({ type, properties: p }) => {
      if (!workers.current.size || !p) {
        idle.clear()
        messages.clear()
        return
      }
      if (type === 'session.created' && p.info) emit(type, sessionInfo(p.info))
      if (type === 'permission.asked') emit('permission.requested', permissionInfo(p))
      if (type === 'message.updated' && p.info) {
        const msg = p.info
        messages.set(msg.id, msg)
        if (msg.time?.completed && d.part[msg.id]?.length) complete(msg)
        if (messages.size > 500) messages.delete(messages.keys().next().value)
      }
      if (type === 'session.status' && p.status?.type !== 'idle') idle.delete(p.sessionID)
      if (type === 'session.idle' || (type === 'session.status' && p.status?.type === 'idle')) {
        for (const msg of messages.values()) if (msg.sessionID === p.sessionID) complete(msg)
        const session = d.session.find((s) => s.id === p.sessionID)
        if (session && !idle.has(session.id)) {
          idle.add(session.id)
          emit('session.idle', sessionInfo(session))
        }
      }
    }
    return () => {
      delete d.pluginEvent
    }
  }, [d])
  return workers.current
}

function Output({ data, run, close }) {
  return (
    <section className="pluginOutput" aria-label={data.title}>
      <div className="row">
        <small>{data.plugin.name}</small>
        <div className="spacer" />
        {close && (
          <button className="icon" aria-label="关闭插件视图" onClick={close}>
            <X size={15} />
          </button>
        )}
      </div>
      {data.title !== data.plugin.name && <strong>{data.title}</strong>}
      <div className="pluginBody">{data.text}</div>
      {data.actions.length > 0 && (
        <div className="row">
          {data.actions.map((a, i) => (
            <button key={i} onClick={() => run(data.plugin, a.command)}>
              {a.title}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
function Command({ command, run, compact = false }) {
  const Glyph = icons.get(command.icon) || Puzzle
  return (
    <button
      type="button"
      aria-label={command.title}
      title={
        command.title === command.pluginName
          ? command.title
          : command.title + ' · ' + command.pluginName
      }
      className={compact ? 'icon' : 'pluginCommand'}
      onClick={() => run(command)}
    >
      <Glyph size={compact ? 16 : 14} />
      {!compact && command.title}
    </button>
  )
}

export function useProjectPlugins(ctx) {
  const { extension, plugins, bridge, setProject, preview, reloads } = usePlugin()
  const { id, current, d, online, report, setTab, tab, collapse } = ctx
  const slot = extension?.slot(ctx.api)
  const pluginRef = slot?.pluginRef
  // A different chat engine hides OpenCode commands, but does not end the
  // project's worker subscriptions or reset their in-memory event state.
  const ready = online && d.ready
  const connected = ready && !ctx.background
  const enabled = useMemo(
    () => (ready ? plugins.filter((p) => p.enabled && p.digest && !p.problem) : []),
    [ready, plugins],
  )
  const active = connected ? enabled : []
  const [palette, openPalette] = useState(false)
  const [settings, edit] = useState(null)
  const [menu, setMenu] = useState(null)
  const [views, setViews] = useState({})
  const [notice, notify] = useState(null)
  function show(plugin, data) {
    const slot = ['dialog', 'page'].includes(data.view) ? 'modal' : data.view
    if (slot === 'modal' && document.querySelector('dialog[open]:not(.pluginView)'))
      throw Error('请先关闭当前窗口')
    setViews((old) => ({ ...old, [slot]: { ...data, plugin, reload: reloads[plugin.id] } }))
    if (slot === 'panel') setTab('plugin')
    if (slot === 'sidebar') collapse(false)
  }
  const host = useRef(null)
  host.current = { ...ctx, preview, show, notify: (p, data) => notify({ ...data, plugin: p }) }
  const [source] = useState(statusSource)
  const workers = useWorkers(host, enabled, reloads, source)
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => notify(null), 4500)
    return () => clearTimeout(timer)
  }, [notice])
  useLayoutEffect(() => {
    if (!connected) return
    setProject({
      profileID: ctx.profileID,
      route: ctx.api.route,
      directory: ctx.directory,
      models: d.models,
      reloadConfig: () => host.current.reloadConfig?.(),
    })
    return () => setProject(null)
  }, [connected, ctx.profileID, ctx.directory, ctx.api, d.models])
  useLayoutEffect(() => {
    function hotkey(e) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === 'p' &&
        !e.isComposing &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        openPalette(true)
      }
    }
    if (connected) addEventListener('keydown', hotkey)
    return () => removeEventListener('keydown', hotkey)
  }, [connected])
  useLayoutEffect(() => {
    if (!connected) {
      openPalette(false)
      edit(null)
      setMenu(null)
      return
    }
    const instance = {
      palette: () => openPalette(true),
      async settings(plugin) {
        if (plugin.runtime === 'native') return pluginRef?.current?.()
        try {
          const values = await dataRequest(plugin, ctx, 'settings.list')
          if (bridge.current === instance) edit({ plugin, values })
        } catch (e) {
          report(e.message)
        }
      },
    }
    bridge.current = instance
    return () => {
      bridge.current = null
    }
  }, [connected, plugins, pluginRef])
  const commands = active.flatMap((p) => {
    const list =
      p.runtime === 'native' && !p.commands.length
        ? [{ id: 'controls', title: '自动批准设置', menu: ['composer.toolbar'] }]
        : p.commands
    return list.map((c) => ({ ...c, pluginId: p.id, pluginName: p.name, plugin: p }))
  })
  function available(location, target = {}) {
    return commands.filter(
      (c) =>
        (!location || c.menu.includes(location)) &&
        matches(c.when, { session: current, ...target }),
    )
  }
  function run(c, target = {}) {
    setMenu(null)
    openPalette(false)
    if (!c || !matches(c.when, { session: current, ...target })) return
    if (c.plugin.runtime === 'native') return pluginRef?.current?.(target.permission)
    try {
      const worker = workers.get(c.plugin.digest)
      if (worker) worker.run(c, target)
    } catch (e) {
      report(e.message)
    }
  }
  const buttons = (list, target, compact) =>
    list.map((c) => (
      <Command
        key={c.pluginId + '/' + c.id}
        command={c}
        run={(item) => run(item, target)}
        compact={compact}
      />
    ))
  const pinned = available('composer.toolbar').filter(
    (c) => c.plugin.runtime === 'worker' && c.plugin.pins.includes(c.id),
  )
  function openMenu(e, location, target) {
    if (e.defaultPrevented || !available(location, target).length) return
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    setMenu({ x: e.clientX || rect.left, y: e.clientY || rect.bottom, location, target })
  }
  function messageTarget(message, article) {
    const s = window.getSelection()
    const selection =
      s && article.contains(s.anchorNode) && article.contains(s.focusNode) ? s.toString() : ''
    return { message, selection }
  }
  function messageButton(m) {
    if (!available('message.context', { message: m }).length) return null
    return (
      <button
        type="button"
        aria-label="消息插件"
        title="消息插件"
        className="icon"
        onClick={(e) =>
          openMenu(
            e,
            'message.context',
            messageTarget(m, e.currentTarget.closest('[data-entry], article')),
          )
        }
      >
        <Puzzle size={14} />
      </button>
    )
  }
  function closeView(key) {
    setViews((old) => ({ ...old, [key]: null }))
  }
  function output(key) {
    const data = views[key]
    if (
      !data ||
      !active.some((p) => p.digest === data.plugin.digest && reloads[p.id] === data.reload)
    )
      return null
    return (
      <Output
        data={data}
        close={key === 'panel' ? null : () => closeView(key)}
        run={(p, id) => run(commands.find((c) => c.pluginId === p.id && c.id === id))}
      />
    )
  }
  const modal = output('modal'),
    panel = output('panel')
  useLayoutEffect(() => {
    if (tab === 'plugin' && !panel) setTab('')
  }, [tab, !!panel])
  useEffect(() => {
    setViews((old) =>
      Object.fromEntries(
        Object.entries(old).filter(
          ([, v]) =>
            v &&
            connected &&
            plugins.some(
              (p) => p.enabled && p.digest === v.plugin.digest && reloads[p.id] === v.reload,
            ),
        ),
      ),
    )
  }, [connected, plugins, reloads])
  // Context-only commands require a target and cannot run from a global palette.
  const paletteItems = available().filter(
    (c) =>
      !c.menu.length ||
      c.menu.some((place) => !['message.context', 'permission.actions'].includes(place)),
  )
  const inspector = available('inspector.panel')
  const sidebar = commands.filter(
    (c) =>
      (c.menu.includes('sidebar.panel') || c.menu.includes('page')) &&
      matches(c.when, { session: current }),
  )
  return {
    status: {
      source,
      active,
      icons,
      canRun(plugin, id) {
        const command = plugin.commands.find((c) => c.id === id)
        return !!command && matches(command.when, { session: current })
      },
      run(plugin, id) {
        run(commands.find((c) => c.plugin === plugin && c.id === id))
      },
    },
    controls: (
      <>
        {slot && <div style={{ display: 'contents' }} ref={slot.mount} />}
        {buttons(pinned, {}, true)}
      </>
    ),
    renderAction: (item, busy) => (
      <>
        {extension && (
          <extension.Action item={item} busy={busy} open={() => pluginRef.current?.(item)} />
        )}
        {!!available('permission.actions', { permission: item }).length && (
          <button
            type="button"
            className="icon"
            title="审批插件"
            aria-label="审批插件"
            disabled={busy}
            onClick={(e) => openMenu(e, 'permission.actions', { permission: item })}
          >
            <Puzzle size={15} />
          </button>
        )}
      </>
    ),
    sessionMenu: (session, close) =>
      available('session.context', { session }).map((c) => (
        <Command
          key={c.pluginId + '/' + c.id}
          command={c}
          run={() => {
            close()
            run(c, { session })
          }}
        />
      )),
    messageButton,
    messageContext: (e, m) => openMenu(e, 'message.context', messageTarget(m, e.currentTarget)),
    sidebar: (
      <>
        {!!sidebar.length && <div className="pluginSidebarCommands">{buttons(sidebar, {})}</div>}
        {output('sidebar')}
      </>
    ),
    inspector: !!inspector.length && (
      <button
        aria-label="面板插件"
        title="面板插件"
        className="ins-icon"
        onClick={(e) => openMenu(e, 'inspector.panel', {})}
      >
        <Puzzle size={15} />
      </button>
    ),
    panel,
    extras: (
      <>
        {notice && (
          <Notice role="status" className="pluginNotice">
            <small>{notice.plugin.name}</small> {notice.title} {notice.body}
          </Notice>
        )}
        {menu && (
          <ContextMenu
            label={
              {
                'message.context': '消息快捷操作',
                'inspector.panel': '面板插件',
                'permission.actions': '审批插件',
              }[menu.location]
            }
            target={menu}
            close={() => setMenu(null)}
          >
            {buttons(available(menu.location, menu.target), menu.target)}
          </ContextMenu>
        )}
        {palette && (
          <CommandPalette
            commands={paletteItems}
            run={(c) => run(c)}
            close={() => openPalette(false)}
          />
        )}
        {settings && (
          <PluginSettings
            {...settings}
            close={() => edit(null)}
            save={async (values) => {
              await dataRequest(settings.plugin, ctx, 'settings.save', [values])
              workers.get(settings.plugin.digest)?.event('settings.changed', {})
            }}
          />
        )}
        {modal && (
          <Modal
            label={views.modal.title}
            close={() => closeView('modal')}
            className={views.modal.view === 'page' ? 'pluginView pluginPage' : 'pluginView'}
          >
            {modal}
          </Modal>
        )}
      </>
    ),
  }
}
