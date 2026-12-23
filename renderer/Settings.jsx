import { useLayoutEffect, useRef, useState } from 'react'
import {
  Bell,
  ChevronRight,
  Database,
  Monitor,
  Moon,
  Puzzle,
  Settings as Gear,
  Sun,
  Server,
  X,
  Plus,
  ArrowUpRight,
  Check,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from './Messages'
import CacheDialog from './CacheDialog'
import ServiceMenu, { states, serviceProgress } from './ServiceMenu'
import { usePlugin } from './Plugins'
import { hostLabel } from './sessions.mjs'
import './settings.css'

const modes = [
  ['system', '跟随系统', Monitor],
  ['light', '浅色', Sun],
  ['dark', '深色', Moon],
]
const panels = [
  ['general', '常规', Gear],
  ['hosts', '主机', Server],
  ['notifications', '通知', Bell],
  ['history', '本地数据', Database],
  ['plugins', '插件管理', Puzzle],
]
function Toggle({ name, detail, checked, change, disabled }) {
  return (
    <label className="preference">
      <span>
        {name}
        {detail && <small>{detail}</small>}
      </span>
      <input
        aria-label={name}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => change(e.target.checked)}
      />
    </label>
  )
}

function Host({ host, expanded, toggle }) {
  const { desk, profile, status, attached } = host
  const address = hostLabel(profile)
  const [alias, setAlias] = useState(profile.alias || '')
  const busy = !!(host.busy || serviceProgress[status.phase])
  const connecting = ['connecting', 'reconnecting'].includes(status.phase)
  const stopped = status.phase === 'stopped'
  const name = profile.alias || address
  const title = address + ' · OpenCode ' + (profile.port || '自动')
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
  useLayoutEffect(() => {
    if (expanded) row.current.scrollIntoView({ block: 'nearest' })
  }, [expanded])
  const row = useRef()
  return (
    <section className="savedHost" ref={row} aria-label={title}>
      <button
        type="button"
        className="hostDetails"
        aria-expanded={expanded}
        onClick={toggle}
        title={title}
      >
        <ChevronRight size={14} />
        <span>
          <b>{name}</b>
          <small>{profile.alias ? title : 'OpenCode ' + (profile.port || '自动')}</small>
        </span>
        <small className="row">
          {(status.phase === 'online' || status.error) && (
            <i className="dot" data-phase={status.error ? 'offline' : 'online'} />
          )}
          {status.error ? '连接失败' : states[status.phase]}
        </small>
      </button>
      {expanded && (
        <div className="hostFields">
          {(host.serviceError || status.error) && (
            <div role="alert" className="error">
              {host.serviceError || status.error}
            </div>
          )}
          <div className="row hostActions">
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
            {attached && (
              <Button size="sm" variant="neutral" disabled={busy} onClick={host.disconnect}>
                {connecting ? '取消连接' : '断开连接'}
              </Button>
            )}
            {status.route && (
              <button
                onClick={() => {
                  desk.showSettings(null)
                  desk.pick(host)
                }}
              >
                添加项目
              </button>
            )}
            {!attached && !connecting && (
              <>
                <button disabled={busy} onClick={() => desk.openForm(host.id)}>
                  编辑连接
                </button>
                <button disabled={busy} className="error" onClick={remove}>
                  移除主机
                </button>
              </>
            )}
            <div className="spacer" />
            <ServiceMenu
              profile={profile}
              status={status}
              disabled={busy}
              onAction={(a) => desk.control(host, a)}
            />
          </div>
          <form
            className="row hostAlias"
            onSubmit={async (e) => {
              e.preventDefault()
              if (await desk.preference('alias', alias, host.id)) setAlias(alias.trim())
            }}
          >
            <label>
              显示名称
              <Input
                placeholder={address}
                disabled={connecting || busy}
                maxLength={64}
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
              />
            </label>
            {alias !== (profile.alias || '') && (
              <button type="submit" disabled={connecting || busy}>
                <Check size={14} />
                保存
              </button>
            )}
          </form>
          <Toggle
            name="允许启动时自动连接"
            checked={profile.auto !== false}
            disabled={connecting || busy}
            change={(value) => desk.preference('auto', value, host.id)}
          />
        </div>
      )}
    </section>
  )
}
function Hosts({ desk, close }) {
  const [selected, select] = useState(desk.settings.hostID || desk.active?.id)
  return (
    <>
      {[...desk.hosts.values()].map((host) => (
        <Host
          host={host}
          key={host.id}
          expanded={host.id === selected}
          toggle={() => select(selected === host.id ? null : host.id)}
        />
      ))}
      {!desk.hosts.size && <button onClick={close}>返回连接页面</button>}
    </>
  )
}

export function SettingsDialog({ desk, onTheme }) {
  const dialog = useRef()
  const { open, warning } = usePlugin()
  const { key } = desk.settings
  const close = () => desk.showSettings(null)
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    el.querySelector('[aria-current="page"]')?.focus()
    return () => el.close()
  }, [])
  const toggle = (id, name, detail) => (
    <Toggle
      name={name}
      detail={detail}
      checked={desk.preferences[id]}
      change={(v) => desk.preference(id, v)}
    />
  )
  return (
    <dialog
      ref={dialog}
      className="localDialog settingsDialog"
      aria-label="设置"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <nav aria-label="设置分类">
        <b>设置</b>
        {panels.map(([id, label, Glyph]) => (
          <button
            type="button"
            key={id}
            aria-current={id === key ? 'page' : undefined}
            onClick={() => {
              if (id === 'plugins') {
                close()
                open()
              } else desk.showSettings(id)
            }}
          >
            <Glyph size={16} />
            {label}
            {id === 'plugins' && <ArrowUpRight size={13} />}
            {((id === 'history' && desk.cacheError) || (id === 'plugins' && warning)) && (
              <i className="dot" data-phase="offline" />
            )}
          </button>
        ))}
      </nav>
      <section className="settingsPane">
        <header className="row">
          <b>{panels.find(([id]) => id === key)?.[1]}</b>
          <div className="spacer" />
          {key === 'hosts' && !!desk.active && (
            <button onClick={() => desk.openForm(true)}>
              <Plus size={15} />
              添加主机
            </button>
          )}
          <Icon title="关闭设置" icon={X} onClick={close} />
        </header>
        <div className="settingsBody" key={key}>
          {desk.error && (
            <div className="error" role="alert">
              {desk.error}
            </div>
          )}
          {key === 'general' && (
            <>
              <div className="preference">
                外观
                <div className="appearance row" role="group" aria-label="外观">
                  {modes.map(([id, label, Glyph]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={desk.theme === id}
                      onClick={() => onTheme(id)}
                    >
                      <Glyph size={14} />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {toggle(
                'restore',
                '启动时恢复连接',
                '仅连接上次打开的项目和有任务或请求待处理的主机。',
              )}
            </>
          )}
          {key === 'hosts' && <Hosts desk={desk} close={close} />}
          {key === 'notifications' && (
            <>
              {toggle('requests', '权限请求和提问')}
              {toggle('completions', '任务完成和后台更新')}
              {toggle('downloads', '下载结果')}
              <small>这些开关只影响系统通知，侧栏仍会标记待处理和未读会话。</small>
            </>
          )}
          {key === 'history' && <CacheDialog desk={desk} close={close} />}
        </div>
      </section>
    </dialog>
  )
}

export default function Settings({ desk, compact = false }) {
  const { warning } = usePlugin()
  const problem = [warning && '插件异常', desk.cacheError].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      aria-label="设置"
      aria-haspopup="dialog"
      title={problem || '设置'}
      aria-description={problem || undefined}
      className={compact ? 'settingsButton icon' : 'settingsButton'}
      onClick={() => desk.showSettings()}
    >
      <Gear size={16} />
      {!compact && '设置'}
      {problem && <i className="dot" data-phase="offline" />}
    </button>
  )
}
