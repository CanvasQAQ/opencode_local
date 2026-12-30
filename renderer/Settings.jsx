import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronRight,
  ChevronsUpDown,
  Command,
  Database,
  FileClock,
  Monitor,
  Moon,
  Plus,
  Puzzle,
  Server,
  Settings as Gear,
  Stethoscope,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from './Messages'
import PopupButton from './PopupButton'
import CacheDialog from './CacheDialog'
import ConnectionLog from './ConnectionLog'
import ServiceMenu, { stateLabel, operationProgress, serviceLabel } from './ServiceMenu'
import { usePlugin } from './Plugins'
import { PluginManager } from './PluginManager'
import { hostLabel } from './sessions.mjs'
import { waitOptions } from '../desktop/connection-timeout.cjs'
import './settings.css'

const modes = [
  ['system', '跟随系统', Monitor],
  ['light', '浅色', Sun],
  ['dark', '深色', Moon],
]
const panels = [
  ['general', '常规', Gear],
  ['hosts', '主机', Server],
  ['history', '本地数据', Database],
  ['plugins', '插件管理', Puzzle],
  ['log', '连接日志', FileClock],
]

function navigate(event) {
  const group = event.currentTarget
  const keys = group.matches('nav') ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  const items = [...group.querySelectorAll('button')]
  const index = items.indexOf(event.target)
  const next = {
    [keys[0]]: (index - 1 + items.length) % items.length,
    [keys[1]]: (index + 1) % items.length,
    Home: 0,
    End: items.length - 1,
  }[event.key]
  if (next === undefined) return
  event.preventDefault()
  items[next].focus()
  items[next].click()
}

function Toggle({ name, detail, checked, change, disabled }) {
  return (
    <label className="preference" title={detail}>
      <span>{name}</span>
      <input
        aria-description={detail}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => change(e.target.checked)}
      />
    </label>
  )
}

function NamePreference({ label, value, draft, edit, placeholder, save, disabled }) {
  const id = useId()
  const [saving, setSaving] = useState(false)
  const dirty = draft !== undefined && draft !== value
  async function submit(event) {
    event.preventDefault()
    if (!dirty || saving || disabled) return
    setSaving(true)
    try {
      if (await save(draft.trim())) edit(undefined)
    } finally {
      setSaving(false)
    }
  }
  return (
    <form className="preference namePreference" onSubmit={submit}>
      <label htmlFor={id}>{label}</label>
      <div>
        <Input
          id={id}
          placeholder={placeholder}
          disabled={disabled}
          readOnly={saving}
          maxLength={64}
          value={draft ?? value}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && dirty && !e.nativeEvent.isComposing) {
              e.preventDefault()
              edit(undefined)
            }
          }}
        />
        {dirty && <Icon type="submit" title="保存" icon={Check} disabled={disabled || saving} />}
      </div>
    </form>
  )
}

function General({ desk, onTheme, name, edit }) {
  const toggle = (id, name, detail) => (
    <Toggle
      name={name}
      detail={detail}
      checked={desk.preferences[id]}
      change={(v) => desk.preference(id, v)}
    />
  )
  return (
    <>
      <div className="preference">
        外观
        <div className="appearance row" role="group" aria-label="外观" onKeyDown={navigate}>
          {modes.map(([id, label, Glyph]) => (
            <button
              key={id}
              type="button"
              aria-pressed={desk.theme === id}
              tabIndex={desk.theme === id ? 0 : -1}
              onClick={() => onTheme(id)}
            >
              <Glyph size={15} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>
      <NamePreference
        label="本地显示名"
        placeholder={desk.preferences.defaultDisplayName}
        value={desk.preferences.displayName || ''}
        draft={name}
        edit={edit}
        save={(value) => desk.preference('displayName', value)}
      />
      {toggle('restore', '启动时恢复连接', '恢复上次打开的项目和有待处理任务的主机')}
      <div className="preference">
        <label htmlFor="connectionTimeout">连接等待时间</label>
        <select
          id="connectionTimeout"
          title="用于 SSH 连接、OpenCode 状态检查和项目同步。下次请求生效。"
          value={desk.preferences.connectionTimeout}
          onChange={(e) => desk.preference('connectionTimeout', Number(e.target.value))}
        >
          {waitOptions.map((seconds) => (
            <option key={seconds} value={seconds}>
              {seconds} 秒
            </option>
          ))}
        </select>
      </div>
      <section className="notificationSettings" aria-label="系统通知">
        <h3>系统通知</h3>
        {toggle('requests', '权限请求和提问')}
        {toggle('completions', '任务完成和后台更新')}
        {toggle('downloads', '下载结果')}
      </section>
    </>
  )
}

function Host({ host, expanded, toggle, alias, edit }) {
  const { desk, profile, status, attached } = host
  const row = useRef()
  const fields = useId()
  const address = hostLabel(profile)
  const progress = operationProgress(host)
  const busy = !!progress
  const connecting = ['connecting', 'reconnecting'].includes(status.phase)
  const stopped = status.phase === 'stopped'
  const name = profile.alias || address
  const service = serviceLabel(profile)
  const title = address + ' · ' + service
  function remove() {
    if (
      confirm(
        '移除主机 ' +
          title +
          '？本地保存的连接、项目、会话记录和草稿将清除。远程文件和会话会保留。',
      )
    )
      void desk.forget(host.id)
  }
  // The parent dialog needs to be open before a deep-linked host can scroll.
  useEffect(() => {
    if (expanded) row.current.scrollIntoView({ block: 'nearest' })
  }, [expanded])
  return (
    <section className="savedHost" ref={row} aria-label={title}>
      <button
        type="button"
        className="hostDetails"
        aria-expanded={expanded}
        aria-controls={expanded ? fields : undefined}
        onClick={toggle}
        title={title}
      >
        <span>
          <b>{name}</b>
          <small>{profile.alias ? title : service}</small>
        </span>
        <small className="row">
          {(status.phase === 'online' || status.error) && (
            <i className="dot" data-phase={status.error ? 'offline' : 'online'} />
          )}
          {progress || stateLabel(status)}
        </small>
        <ChevronRight size={15} aria-hidden="true" />
      </button>
      {expanded && (
        <div id={fields} className="hostFields">
          {!busy && (host.serviceError || status.error) && (
            <div role="alert" className="error">
              <span>{host.serviceError || status.error}</span>
              <button className="logLink" onClick={() => desk.showSettings('log', host.id)}>
                查看日志
              </button>
            </div>
          )}
          <NamePreference
            label="显示名称"
            placeholder={address}
            disabled={connecting || busy}
            value={profile.alias || ''}
            draft={alias}
            edit={edit}
            save={(value) => desk.preference('alias', value, host.id)}
          />
          <Toggle
            name="允许启动时自动连接"
            checked={profile.auto !== false}
            disabled={connecting || busy}
            change={(value) => desk.preference('auto', value, host.id)}
          />
          <div className="row hostActions">
            {!attached && !connecting && (
              <button disabled={busy} className="removeHost" onClick={remove}>
                <Trash2 size={14} aria-hidden="true" />
                移除主机
              </button>
            )}
            <div className="spacer" />
            {busy || connecting ? (
              <button className="logLink" onClick={() => desk.showSettings('log', host.id)}>
                查看日志
              </button>
            ) : (
              <button onClick={() => desk.diagnose(profile)} title="只读检查 SSH 和 OpenCode 服务">
                <Stethoscope size={15} />
                连接排障
              </button>
            )}
            {!stopped && (
              <ServiceMenu
                profile={profile}
                status={status}
                disabled={busy}
                onAction={(a) => desk.control(host, a)}
                labeled
              />
            )}
            {!attached && !connecting && (
              <Button
                variant="neutral"
                size="sm"
                disabled={busy}
                onClick={() => desk.openForm(host.id)}
              >
                编辑连接
              </Button>
            )}
            {attached && (
              <Button size="sm" variant="neutral" disabled={busy} onClick={host.disconnect}>
                {connecting ? '取消连接' : '断开连接'}
              </Button>
            )}
            {(!attached || status.phase === 'offline') && !stopped && !connecting && (
              <Button disabled={busy} size="sm" onClick={() => desk.ensure(host)}>
                {status.error ? '重试' : '连接'}
              </Button>
            )}
            {stopped && (
              <Button size="sm" disabled={busy} onClick={() => desk.control(host, 'start')}>
                启动服务
              </Button>
            )}
            {status.route && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  desk.showSettings(null)
                  desk.pick(host)
                }}
              >
                添加项目
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

export function SettingsDialog({ desk, onTheme }) {
  const dialog = useRef()
  const title = useId()
  const [selected, select] = useState(desk.settings.hostID || desk.active?.id)
  const [aliases, setAliases] = useState({})
  const [name, editName] = useState()
  const { manager, bridge, warning } = usePlugin()
  const { key } = desk.settings
  const close = () => desk.showSettings(null)
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    el.querySelector('[aria-current="page"]')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="localDialog settingsDialog"
      aria-label="设置"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <nav aria-label="设置分类" onKeyDown={navigate}>
        <h1>设置</h1>
        {panels.map(([id, label, Glyph]) => (
          <button
            type="button"
            key={id}
            aria-current={id === key ? 'page' : undefined}
            tabIndex={id === key ? 0 : -1}
            onClick={() => desk.showSettings(id)}
          >
            <Glyph size={16} aria-hidden="true" />
            {label}
            {((id === 'history' && desk.cacheError) || (id === 'plugins' && warning)) && (
              <i className="dot" data-phase="offline" />
            )}
          </button>
        ))}
      </nav>
      <section className="settingsPane" aria-labelledby={title}>
        <header className="row">
          <h2 id={title}>{panels.find(([id]) => id === key)?.[1]}</h2>
          <div className="spacer" />
          {key === 'hosts' && !!desk.active && (
            <button onClick={() => desk.openForm(true)}>
              <Plus size={15} aria-hidden="true" />
              添加主机
            </button>
          )}
          {key === 'plugins' && manager.project && (
            <button
              title={navigator.platform.startsWith('Mac') ? '⌘ ⇧ P' : 'Ctrl + Shift + P'}
              onClick={() => {
                close()
                bridge.current?.palette()
              }}
            >
              <Command size={15} aria-hidden="true" />
              插件命令
            </button>
          )}
          <Icon title="关闭设置" icon={X} onClick={close} />
        </header>
        {desk.error && (
          <div className="error" role="alert">
            {desk.error}
          </div>
        )}
        <div className="settingsBody" key={key}>
          {key === 'general' && (
            <General desk={desk} onTheme={onTheme} name={name} edit={editName} />
          )}
          {key === 'hosts' && !desk.hosts.size && (
            <button className="returnToConnect" onClick={close}>
              返回连接页面
            </button>
          )}
          {key === 'hosts' &&
            Array.from(desk.hosts.values(), (host) => (
              <Host
                host={host}
                key={host.id}
                alias={aliases[host.id]}
                edit={(value) => setAliases((old) => ({ ...old, [host.id]: value }))}
                expanded={host.id === selected}
                toggle={() => select(selected === host.id ? null : host.id)}
              />
            ))}
          {key === 'history' && <CacheDialog desk={desk} close={close} />}
          {key === 'log' && <ConnectionLog desk={desk} initial={desk.settings.hostID} />}
          {key === 'plugins' && (
            <PluginManager
              {...manager}
              openSettings={(plugin) => {
                close()
                bridge.current?.settings(plugin)
              }}
            />
          )}
        </div>
      </section>
    </dialog>
  )
}
function useSettingsWarning(desk) {
  const { warning } = usePlugin()
  const problem = [warning && '插件异常', desk.cacheError].filter(Boolean).join(' · ')
  return { warning, problem }
}

const graphemes = new Intl.Segmenter()

export function ProfileMenu({ desk, statusMenu }) {
  const { warning, problem } = useSettingsWarning(desk)
  const name = desk.preferences.displayName || desk.preferences.defaultDisplayName || '本地用户'
  const description = [name, problem].filter(Boolean).join(' · ')
  return (
    <PopupButton
      className="settingsButton profileTrigger"
      label="个人菜单"
      popupClass="profilePopup"
      aria-label="个人菜单"
      aria-description={description}
      title={description}
      trigger={
        <>
          <span className="profileAvatar" aria-hidden="true">
            {graphemes.segment(name).containing(0).segment.toUpperCase()}
            {problem && <i className="dot" data-phase="offline" />}
          </span>
          <span className="profileName" dir="auto">
            {name}
          </span>
          <ChevronsUpDown size={14} aria-hidden="true" />
        </>
      }
    >
      {(close) => {
        function open(key) {
          close()
          desk.showSettings(key)
        }
        return (
          <>
            {statusMenu?.(close)}
            <button type="button" onClick={() => open('plugins')}>
              <Puzzle size={15} aria-hidden="true" />
              插件管理
              {warning && <i className="dot" data-phase="offline" title="插件异常" />}
            </button>
            <button
              type="button"
              aria-keyshortcuts="Meta+, Control+,"
              onClick={() => open('general')}
            >
              <Gear size={15} aria-hidden="true" />
              设置
              {desk.cacheError && (
                <i className="dot" data-phase="offline" title={desk.cacheError} />
              )}
              <kbd aria-hidden="true">{navigator.platform.startsWith('Mac') ? '⌘,' : 'Ctrl+,'}</kbd>
            </button>
          </>
        )
      }}
    </PopupButton>
  )
}

export default function Settings({ desk }) {
  const { problem } = useSettingsWarning(desk)
  return (
    <button
      type="button"
      aria-label="设置"
      aria-haspopup="dialog"
      title={problem || '设置'}
      aria-description={problem || undefined}
      className="settingsButton icon"
      onClick={() => desk.showSettings()}
    >
      <Gear size={16} />
      {problem && <i className="dot" data-phase="offline" />}
    </button>
  )
}
