import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ChevronRight, FolderOpen, Pin, Plus, Search, Settings2, Trash2, X } from 'lucide-react'
import { permissions as permissionNames } from '../desktop/plugin-manifest.cjs'
import RemotePlugins from './RemotePlugins'
import './plugins.css'

export function Modal({ label, close, className = '', children, ...props }) {
  const ref = useRef()
  useLayoutEffect(() => {
    const el = ref.current
    el.showModal()
    el.querySelector('input[role="combobox"]')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={'plugins ' + className}
      aria-label={label}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      {...props}
    >
      {children}
    </dialog>
  )
}

function Tool({ label, icon: Glyph, ...props }) {
  return (
    <button type="button" className="icon" title={label} aria-label={label} {...props}>
      <Glyph size={15} aria-hidden="true" />
    </button>
  )
}

function PluginRow({ plugin, manage, busy, connected, openSettings, openServer, full }) {
  const [open, expand] = useState(false)
  const [removing, ask] = useState(false)
  const { name, id, version, problem, developer, signed, enabled, runtime, pins } = plugin
  const native = runtime === 'native'
  const commands =
    native && plugin.api === 1
      ? []
      : plugin.commands.filter((c) => c.menu?.includes('composer.toolbar'))
  const settings = native || plugin.settings.length > 0
  const client = !plugin.server || settings || plugin.commands.length || plugin.permissions.length
  const details = useId()
  const source = developer ? '开发目录 · 未签名' : signed ? '签名已验证' : '未签名'
  const modify = (action, data) => manage({ action, id, ...data })

  return (
    <section role="group" aria-label={name} className="pluginItem">
      <div className="row">
        <button
          type="button"
          className="pluginTitle"
          aria-label="插件详情"
          aria-expanded={open}
          aria-controls={details}
          title={name}
          onClick={() => expand(!open)}
        >
          <ChevronRight size={14} aria-hidden="true" />
          <span>{name}</span>
          {version && <small>{version}</small>}
        </button>
        {removing ? (
          <>
            <Button size="sm" disabled={busy} variant="ghost" onClick={() => ask(false)}>
              取消
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                if (!(await modify('remove'))) ask(false)
              }}
            >
              确认卸载
            </Button>
          </>
        ) : (
          <>
            {!problem && settings && (
              <Tool
                label="插件设置"
                icon={Settings2}
                title={!connected ? '请先打开项目' : !enabled ? '请先启用插件' : '插件设置'}
                disabled={busy || !connected || !enabled}
                onClick={() => openSettings(plugin)}
              />
            )}
            {!problem && plugin.server && (
              <button type="button" className="pluginServerLink" onClick={openServer}>
                管理服务端
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            )}
            {!problem && !!client && (
              <input
                className="pluginSwitch"
                type="checkbox"
                role="switch"
                aria-label={plugin.server ? '启用客户端插件' : '启用插件'}
                title={plugin.server ? '此开关仅影响客户端' : undefined}
                checked={enabled}
                disabled={busy}
                onChange={(e) => modify('enable', { enabled: e.target.checked })}
              />
            )}
            <Tool label="卸载插件" icon={Trash2} disabled={busy} onClick={() => ask(true)} />
          </>
        )}
      </div>
      {removing && plugin.server && (
        <p className="pluginRemoveNote" role="status">
          仅卸载本地插件包，服务端插件会保留。
        </p>
      )}
      {problem && (
        <div className="pluginError" role="alert">
          {problem}
        </div>
      )}
      <div id={details} hidden={!open} className="pluginDetails">
        {plugin.description && <p>{plugin.description}</p>}
        <div className="row">
          <small>
            {id}
            {!problem && ' · ' + source}
          </small>
          <div className="spacer" />
          {developer ? (
            <button disabled={busy} onClick={() => modify(problem ? 'developer' : 'reload')}>
              {problem ? '重新选择目录' : '重新加载'}
            </button>
          ) : (
            <button disabled={busy} onClick={() => modify('install')}>
              从文件更新
            </button>
          )}
        </div>
        {!problem && !!client && (
          <p>
            {native
              ? '此插件拥有客户端界面权限，可读取项目和会话，也能代你批准请求。'
              : plugin.permissions.map((p) => permissionNames[p] || p).join('、') ||
                '未申请额外权限'}
          </p>
        )}
        {!problem && !!commands.length && (
          <div className="pluginPins">
            <small>输入框工具栏{full && ' · 已固定 3 项'}</small>
            {commands.map(({ id: command, title }) => {
              const pinned = pins.includes(command)
              return (
                <button
                  type="button"
                  key={command}
                  disabled={busy || (full && !pinned)}
                  aria-label={'固定到工具栏 ' + title}
                  title={pinned ? '取消固定' : '固定到工具栏'}
                  aria-pressed={pinned}
                  onClick={() => modify('pin', { command, pinned: !pinned })}
                >
                  <Pin size={14} aria-hidden="true" />
                  {title}
                </button>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}

export function PluginManager({
  plugins,
  busy: localBusy,
  error,
  manage,
  close,
  openSettings,
  openPalette,
  project,
  serverDrafts,
}) {
  const [server, selectServer] = useState(false)
  const [remoteBusy, setRemoteBusy] = useState(false)
  const busy = localBusy || remoteBusy
  const connected = !!project
  const packages = plugins.filter((p) => p.server && p.digest && !p.problem)
  const [deployed, setDeployed] = useState(null)
  useEffect(() => {
    if (!server || !project || busy) return
    let active = true
    window.desktop
      .plugin({
        action: 'remote',
        operation: 'list',
        id: project.profileID,
        route: project.route,
        directory: project.directory,
      })
      .then((list) => {
        if (active && Array.isArray(list)) setDeployed({ project, list })
      })
    return () => {
      active = false
    }
  }, [project, server, busy])
  if (project && deployed?.project === project) {
    for (const entry of deployed.list) {
      if (!packages.some((p) => p.id === entry.id)) packages.push({ ...entry, remoteOnly: true })
    }
  }
  const managingServer = server && packages.length > 0
  const tabs = useId()
  const [dragging, drag] = useState(false)
  const [dropError, warn] = useState('')
  const full = plugins.reduce((n, item) => n + item.pins.length, 0) >= 3
  function focusTab(next) {
    selectServer(next)
    document.getElementById(tabs + '-tab-' + Number(next)).focus()
  }
  function action(data) {
    warn('')
    return manage(data)
  }
  async function drop(e) {
    e.preventDefault()
    drag(false)
    if (busy) return
    const files = e.dataTransfer.files
    if (files.length !== 1 || !files[0].name.toLowerCase().endsWith('.chamber-plugin'))
      return warn('请拖入一个 .chamber-plugin 文件')
    if (files[0].size > 2 * 1024 * 1024) return warn('插件文件不能超过 2 MB')
    try {
      await action({ action: 'install', bytes: new Uint8Array(await files[0].arrayBuffer()) })
    } catch {
      warn('无法读取插件文件，请重新选择')
    }
  }
  return (
    <Modal
      label="插件管理"
      close={close}
      data-dragging={dragging}
      onDragOver={(e) => {
        e.preventDefault()
        if (!busy && e.dataTransfer.types.includes('Files')) {
          e.dataTransfer.dropEffect = 'copy'
          drag(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) drag(false)
      }}
      onDrop={drop}
    >
      <header className="row">
        <div role="tablist" aria-label="插件位置" className="pluginTabs">
          {['客户端', '服务端'].map((label, index) => {
            const selected = server === !!index
            return (
              <button
                key={label}
                type="button"
                role="tab"
                id={tabs + '-tab-' + index}
                aria-selected={selected}
                aria-controls={tabs + '-panel-' + index}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectServer(!!index)}
                onKeyDown={(e) => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
                  e.preventDefault()
                  focusTab(e.key === 'End' || (e.key !== 'Home' && !server))
                }}
              >
                {label}
              </button>
            )
          })}
        </div>
        <div className="spacer" />
        {managingServer ? (
          <button
            type="button"
            title="从文件安装到客户端"
            disabled={busy}
            onClick={() => action({ action: 'install' })}
          >
            <Plus size={14} aria-hidden="true" /> 添加插件包
          </button>
        ) : (
          <button
            type="button"
            title={navigator.platform.startsWith('Mac') ? '⌘ ⇧ P' : 'Ctrl + Shift + P'}
            disabled={!connected}
            onClick={openPalette}
          >
            插件命令
          </button>
        )}
        <Tool label="关闭插件管理" icon={X} onClick={close} />
      </header>
      <div
        role="tabpanel"
        id={tabs + '-panel-0'}
        aria-labelledby={tabs + '-tab-0'}
        hidden={server}
        className="pluginList"
      >
        {plugins.map((plugin) => (
          <PluginRow
            key={plugin.id}
            {...{ plugin, busy, connected, openSettings, full }}
            manage={action}
            openServer={() => focusTab(true)}
          />
        ))}
        {!plugins.length && (
          <div className="pluginEmpty">
            <span>尚未安装插件</span>
            <small>拖入 .chamber-plugin 文件</small>
          </div>
        )}
      </div>
      <div
        role="tabpanel"
        id={tabs + '-panel-1'}
        aria-labelledby={tabs + '-tab-1'}
        hidden={!server}
        className="pluginList"
      >
        <RemotePlugins {...{ packages, project, busy, serverDrafts, setRemoteBusy }} />
      </div>
      {(dropError || error) && (
        <div role="alert" className="pluginError">
          {dropError || error}
        </div>
      )}
      {!managingServer && (
        <footer className="row">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => action({ action: 'developer' })}
          >
            <FolderOpen size={15} /> 从目录加载
          </Button>
          <div className="spacer" />
          <Button size="sm" disabled={busy} onClick={() => action({ action: 'install' })}>
            <Plus size={15} /> 从文件安装
          </Button>
        </footer>
      )}
    </Modal>
  )
}

export function PluginSettings({ plugin, values, save, close }) {
  const [form, set] = useState(() =>
    Object.fromEntries(
      plugin.settings.map((field) => [
        field.key,
        values?.[field.key] ?? field.default ?? (field.type === 'boolean' ? false : ''),
      ]),
    ),
  )
  const [busy, saving] = useState(false)
  const [error, report] = useState('')
  async function submit(e) {
    e.preventDefault()
    saving(true)
    try {
      await save(form)
      close()
    } catch (err) {
      report(err.message || '保存失败，请重试')
      saving(false)
    }
  }
  return (
    <Modal label="插件设置" close={close}>
      <header className="row">
        <strong>{plugin.name}</strong>
        <div className="spacer" />
        <Tool label="关闭插件设置" icon={X} onClick={close} />
      </header>
      <form onSubmit={submit}>
        <div className="pluginList">
          {plugin.settings.map(({ key, type, title }) => {
            const flag = type === 'boolean'
            return (
              <label key={key} className="pluginField">
                {title}
                <input
                  aria-label={title}
                  {...(flag
                    ? {
                        type: 'checkbox',
                        role: 'switch',
                        className: 'pluginSwitch',
                        checked: form[key],
                      }
                    : { type: 'text', value: form[key], maxLength: 4096 })}
                  disabled={busy}
                  onChange={(e) =>
                    set({ ...form, [key]: flag ? e.target.checked : e.target.value })
                  }
                />
              </label>
            )
          })}
        </div>
        {error && (
          <div className="pluginError" role="alert">
            {error}
          </div>
        )}
        <footer className="row end">
          <Button size="sm" type="button" variant="ghost" onClick={close}>
            取消
          </Button>
          <Button size="sm" type="submit" disabled={busy}>
            保存设置
          </Button>
        </footer>
      </form>
    </Modal>
  )
}

export function CommandPalette({ commands, run, close }) {
  const id = useId()
  const [query, search] = useState('')
  const [cursor, highlight] = useState(0)
  const terms = query.trim().toLowerCase().split(/\s+/)
  const rows = commands.filter((command) => {
    const text = [command.title, command.pluginName, command.pluginId, command.id]
      .join(' ')
      .toLowerCase()
    return terms.every((term) => text.includes(term))
  })
  const active = cursor < rows.length ? cursor : 0
  const activeId = rows.length ? id + '-' + active : undefined
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId, query])
  function navigate(e) {
    if (!rows.length || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(rows[active])
    }
  }
  return (
    <Modal label="插件命令" close={close} className="pluginPalette">
      <header className="row">
        <Search size={16} aria-hidden="true" />
        <input
          role="combobox"
          aria-label="搜索命令"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={id}
          aria-activedescendant={activeId}
          autoComplete="off"
          spellCheck={false}
          placeholder="搜索命令"
          value={query}
          onChange={(e) => {
            search(e.target.value)
            highlight(0)
          }}
          onKeyDown={navigate}
        />
        <Tool label="关闭插件命令" icon={X} onClick={close} />
      </header>
      <div id={id} role="listbox" aria-label="命令">
        {rows.map((command, index) => (
          <div
            key={command.pluginId + '/' + command.id}
            role="option"
            id={id + '-' + index}
            aria-selected={active === index}
            onMouseDown={(e) => e.preventDefault()}
            onPointerMove={() => highlight(index)}
            onClick={() => run(command)}
          >
            <span>{command.title}</span>
            {command.title !== command.pluginName && <small>{command.pluginName}</small>}
          </div>
        ))}
      </div>
      {!rows.length && (
        <div role="status">{commands.length ? '未找到命令' : '当前没有可用命令'}</div>
      )}
    </Modal>
  )
}
