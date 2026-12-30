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
const pending = {
  start: serviceProgress.starting,
  restart: '正在核对远端服务…',
  stop: '正在核对远端服务…',
  disconnect: '正在断开连接…',
  reload: '正在重新加载项目…',
}
export const operationProgress = (host) =>
  serviceProgress[host.status.phase] || pending[host.operation?.action]
export const serviceLabel = ({ port, autoPort }) =>
  'OpenCode ' + (port ? port + (autoPort ? '（自动）' : '（固定）') : '自动')
export const states = {
  ...serviceProgress,
  online: '运行中',
  stopped: '已停止',
  connecting: '正在连接…',
  reconnecting: '正在重新连接…',
  offline: '连接中断',
  idle: '未连接',
}
export const stateLabel = ({ phase, error }) =>
  error ? (phase === 'stopped' ? '状态待确认' : '连接失败') : states[phase]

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
  const blocked = disabled || !!serviceProgress[phase]
  const connecting = phase === 'connecting' || phase === 'reconnecting'
  const busy = blocked || connecting
  const host = (profile.user ? profile.user + '@' : '') + profile.host
  const detail = [host, profile.sshPort && 'SSH ' + profile.sshPort, serviceLabel(profile)]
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
      disabled={blocked || (connecting && !onDisconnect)}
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
                OpenCode {version || '服务'} · {stateLabel(status)}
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
                  {connecting ? '取消连接' : '断开连接'}
                </button>
              </>
            )}
          </>
        )
      }}
    </PopupButton>
  )
}
