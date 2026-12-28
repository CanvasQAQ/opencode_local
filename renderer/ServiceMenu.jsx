import {
  ChevronDown,
  Ellipsis,
  FolderSync,
  Play,
  RefreshCw,
  RotateCw,
  Server,
  Square,
  Unplug,
} from 'lucide-react'
import PopupButton from './PopupButton'

export const serviceProgress = {
  starting: '正在启动服务…',
  restarting: '正在重启服务…',
  stopping: '正在停止服务…',
}
export const states = {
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
  onDisconnect,
  onManage,
  onRefresh,
  disabled = false,
  canReload = false,
  labeled = false,
  inSidebar = false,
}) {
  const { phase, version } = status
  const busy = disabled || !!serviceProgress[phase] || phase === 'connecting'
  const host = (profile.user ? profile.user + '@' : '') + profile.host
  const detail = [
    host,
    profile.sshPort && 'SSH ' + profile.sshPort,
    'OpenCode ' + (profile.port || '自动'),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <PopupButton
      className={labeled ? 'serviceTrigger' : 'serviceTrigger icon'}
      label="OpenCode 服务"
      popupClass="servicePopup"
      aria-label="管理服务"
      aria-description={detail}
      title="管理服务"
      disabled={busy && !onDisconnect}
      trigger={
        labeled ? (
          <>
            管理服务
            <ChevronDown size={14} aria-hidden="true" />
          </>
        ) : inSidebar && onDisconnect ? (
          <Ellipsis size={17} />
        ) : (
          <Server size={15} />
        )
      }
    >
      {(close) => {
        function choose(action) {
          close()
          onAction(action)
        }
        return (
          <>
            <header>
              <strong>
                OpenCode {version || '服务'} · {states[phase]}
              </strong>
              <small title={detail}>{detail}</small>
            </header>
            {onRefresh && phase === 'online' && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    close()
                    onRefresh()
                  }}
                >
                  <RefreshCw size={15} />
                  刷新
                </button>
                <button
                  type="button"
                  disabled={busy || !canReload}
                  onClick={() => {
                    close()
                    onManage()
                  }}
                >
                  <Server size={15} />
                  服务端操作
                </button>
                <hr />
                {canReload && (
                  <button type="button" disabled={busy} onClick={() => choose('reload')}>
                    <FolderSync size={16} />
                    重新加载项目
                  </button>
                )}
              </>
            )}
            {phase !== 'online' && (
              <button type="button" disabled={busy} onClick={() => choose('start')}>
                <Play size={15} />
                启动服务
              </button>
            )}
            {phase !== 'stopped' && (
              <>
                <button
                  type="button"
                  disabled={busy || !profile.port}
                  onClick={() => choose('restart')}
                >
                  <RotateCw size={15} />
                  重启服务
                </button>
                <button
                  type="button"
                  disabled={busy || !profile.port}
                  className="serviceStop"
                  onClick={() => choose('stop')}
                >
                  <Square size={15} />
                  停止服务
                </button>
              </>
            )}
            {onDisconnect && (
              <>
                <hr />
                <button
                  type="button"
                  onClick={() => {
                    close()
                    onDisconnect()
                  }}
                >
                  <Unplug size={15} />
                  断开连接
                </button>
              </>
            )}
          </>
        )
      }}
    </PopupButton>
  )
}
