import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, FolderSync, Play, RotateCw, Server, Square } from 'lucide-react'
import './service-menu.css'

export const serviceProgress = {
  starting: '正在启动服务…',
  restarting: '正在重启服务…',
  stopping: '正在停止服务…',
}
const states = {
  ...serviceProgress,
  online: '运行中',
  stopped: '已停止',
  connecting: '正在连接…',
  reconnecting: '正在重新连接…',
  offline: '连接中断',
  idle: '未连接',
}

export default function ServiceMenu({
  profile,
  status,
  onAction,
  compact = false,
  disabled = false,
  canReload = false,
}) {
  const id = useId()
  const trigger = useRef()
  const popup = useRef()
  const [open, setOpen] = useState(false)
  const { phase, version } = status
  const busy = disabled || !!serviceProgress[phase] || phase === 'connecting'
  const host = (profile.user ? profile.user + '@' : '') + profile.host
  const detail = [
    compact ? host : states[phase],
    profile.sshPort && 'SSH ' + profile.sshPort,
    'OpenCode ' + (profile.port || '自动'),
  ]
    .filter(Boolean)
    .join(' · ')
  useLayoutEffect(() => {
    if (busy) popup.current.hidePopover()
  }, [busy])
  function choose(action) {
    popup.current.hidePopover()
    trigger.current.focus({ preventScroll: true })
    onAction(action)
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={compact ? 'serviceTrigger icon' : 'serviceTrigger'}
        aria-label="管理服务"
        aria-description={compact ? detail : host + ' · ' + detail}
        title={compact ? '管理服务' : host + ' · ' + (version || states[phase])}
        aria-haspopup="dialog"
        aria-controls={id}
        aria-expanded={open}
        popoverTarget={id}
        disabled={busy}
      >
        <Server size={compact ? 15 : 16} />
        {!compact && (
          <>
            <b>{profile.host}</b>
            <i className="dot" data-phase={phase} />
            <ChevronDown size={13} />
          </>
        )}
      </button>
      <section
        id={id}
        ref={popup}
        popover="auto"
        className="servicePopup"
        role="dialog"
        aria-label="OpenCode 服务"
        onBeforeToggle={(event) => setOpen(event.newState === 'open')}
      >
        <header>
          <strong>OpenCode {version || '服务'}</strong>
          <small title={detail}>{detail}</small>
        </header>
        {phase === 'online' && canReload && (
          <>
            <button type="button" onClick={() => choose('reload')}>
              <FolderSync size={16} />
              重新加载项目
            </button>
            <hr />
          </>
        )}
        {phase !== 'online' && (
          <button type="button" onClick={() => choose('start')}>
            <Play size={15} />
            启动服务
          </button>
        )}
        {phase !== 'stopped' && (
          <>
            <button type="button" disabled={!profile.port} onClick={() => choose('restart')}>
              <RotateCw size={15} />
              重启服务
            </button>
            <button
              type="button"
              disabled={!profile.port}
              className="serviceStop"
              onClick={() => choose('stop')}
            >
              <Square size={15} />
              停止服务
            </button>
          </>
        )}
      </section>
    </>
  )
}
