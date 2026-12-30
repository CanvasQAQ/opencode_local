import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy, Stethoscope, Trash2, X } from 'lucide-react'
import { hostName } from './sessions.mjs'
import { waitSeconds } from '../desktop/connection-timeout.cjs'
import './connection-log.css'

const stages = {
  connection: '连接',
  retry: '自动重连',
  config: '连接设置',
  discovery: '服务发现',
  tunnel: 'SSH 隧道',
  health: '健康检查',
  launch: '服务启动',
  stop: '停止服务',
  monitor: '连接监测',
  service: '服务管理',
  events: '事件订阅',
  request: '服务请求',
  terminal: '终端',
  agent: '命令行会话',
}

const two = (n) => String(n).padStart(2, '0')
const ports = (item) =>
  [item.sshPort && 'SSH ' + item.sshPort, item.port && 'OpenCode ' + item.port].filter(Boolean)
const summary = (item) => item.message + (item.count ? ' × ' + item.count : '')
const duration = ({ durationMs: ms, count }) =>
  ms == null
    ? ''
    : (count ? '最近一次 ' : '') + (ms < 1000 ? ms + ' ms' : Number((ms / 1000).toFixed(2)) + ' 秒')
const exit = (item) => item.exitCode && '退出码 ' + item.exitCode

// Older entries predate request templates and the remote inspection marker.
function explain(item) {
  if (!item.reason || item.request || item.detail || item.hint) return item
  if (item.reason === 'HEALTH_TIMEOUT' && item.message.includes('4.5'))
    return {
      ...item,
      message: 'SSH 隧道已建立，旧版客户端等了 4.5 秒仍未完成状态查询。',
      request: 'GET /global/health',
      hint: '网络延迟和服务繁忙都可能造成超时。可在「设置 → 常规」调整连接等待时间。',
    }
  if (item.reason === 'HTTP_500')
    return {
      ...item,
      detail: '远端服务返回了错误。这条旧记录没有保存具体请求和失败原因。',
      hint: '按这条记录的时间查看远端 OpenCode 日志。',
    }
  if (
    ['STOP_FAILED', 'DISCOVERY_PROCESS'].includes(item.reason) &&
    item.message.includes('退出码 11）')
  )
    return {
      ...item,
      message: '无法确认占用端口的程序能否安全管理。',
      exitCode: 11,
      detail: '这条旧记录没有保存具体哪项检查失败。',
      hint: '请核对远端监听地址、端口和运行服务的账号。',
    }
  return item
}

function useCopy(onError) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text)
      onError('')
      setCopied(true)
    } catch {
      onError('复制失败，请检查剪贴板权限')
    }
  }
  return [copied, copy]
}

function RemoteCheck({ item, seconds, onError }) {
  const [copied, copy] = useCopy(onError)
  const { port, stage, request } = item
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  const health = request === 'GET /global/health'
  if (!health && !['stop', 'discovery', 'launch'].includes(stage)) return null
  const command = health
    ? "curl -q --noproxy '*' -sS --max-time " +
      seconds +
      " -o /dev/null -w 'HTTP %{http_code} · %{time_total}s\\n' http://127.0.0.1:" +
      port +
      '/global/health'
    : "ss -ltnp 'sport = :" + port + "'"
  return (
    <details className="logCheck">
      <summary>在远端终端检查</summary>
      <div className="row">
        <code>{command}</code>
        <button
          className="icon"
          aria-label="复制检查命令"
          title="复制检查命令"
          onClick={() => copy(command)}
        >
          {copied ? <Check size={14} aria-label="已复制命令" /> : <Copy size={14} />}
        </button>
      </div>
      {health
        ? '远端很快返回 HTTP 200 时，优先检查网络和 SSH 转发。远端也很慢或报错时，检查端口和 OpenCode 服务日志。'
        : '核对监听地址和程序名称。看不到程序名称时，请用启动服务的账号检查。'}
    </details>
  )
}

// The viewer can resolve saved names locally. The clipboard gets only numbered
// hosts, even when the user has selected a single connection.
function copyText(entries) {
  const numbers = new Map()
  return entries
    .map((item) => {
      if (!numbers.has(item.id)) numbers.set(item.id, numbers.size + 1)
      return [
        new Date(item.at).toISOString(),
        '主机 ' + numbers.get(item.id),
        ...ports(item),
        stages[item.stage],
        item.request,
        duration(item),
        item.reason,
        exit(item),
        summary(item),
        item.detail,
        item.hint,
      ]
        .filter(Boolean)
        .join('  ')
    })
    .join('\n')
}

export default function ConnectionLog({ desk, initial = '' }) {
  const [id, select] = useState(initial)
  const [errors, onlyErrors] = useState(false)
  const [data, setData] = useState()
  const [problem, setProblem] = useState('')
  const [copied, copy] = useCopy(setProblem)
  const { desktop } = desk
  useEffect(() => {
    const read = async () => {
      const result = await desktop.connectionLog().catch(() => null)
      setData(result?.entries ? result : { entries: [], warning: '读取连接日志失败' })
    }
    const off = desktop.onConnectionLog(read)
    read()
    return off
  }, [desktop])
  const entries = (data?.entries || []).map(explain)
  const ids = new Set(entries.map((item) => item.id))
  for (const profile of desk.profiles) ids.add(profile.id)
  if (id) ids.add(id)
  const target = id === initial && desk.logForm ? desk.logForm : desk.hosts.get(id)?.profile
  function label(key) {
    const host = desk.hosts.get(key)
    return host ? host.profile.alias || hostName(host) : '未保存的主机 · ' + key.slice(0, 6)
  }
  const rows = entries
    .filter((item) => (!id || item.id === id) && (!errors || item.reason))
    .reverse()
  async function clear() {
    if (!confirm('清空所有主机的连接日志？此操作无法撤销。')) return
    const result = await desktop.clearConnectionLog().catch(() => null)
    if (!result?.entries) return setProblem('清空日志失败，请重试')
    setProblem('')
    setData(result)
    select('')
    onlyErrors(false)
  }
  return (
    <div className="connectionLog">
      <div className="row logTools">
        <select aria-label="筛选主机" value={id} onChange={(e) => select(e.target.value)}>
          <option value="">全部主机</option>
          {[...ids].map((key) => (
            <option key={key} value={key}>
              {label(key)}
            </option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={errors} onChange={(e) => onlyErrors(e.target.checked)} />
          仅看错误
        </label>
        <div className="spacer" />
        {target && (
          <button title="按当前主机设置运行只读测试" onClick={() => desk.diagnose(target, id)}>
            <Stethoscope size={14} />
            连接排障
          </button>
        )}
        <button
          disabled={!rows.length}
          onClick={() => copy(copyText(rows))}
          aria-label="复制日志"
          title="复制当前列表，主机名称将替换为编号"
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          <span role="status">{copied ? '已复制' : '复制日志'}</span>
        </button>
        <button
          disabled={!entries.length}
          onClick={clear}
          className="icon"
          title="清空全部日志"
          aria-label="清空全部日志"
        >
          <Trash2 size={15} />
        </button>
      </div>
      {(problem || data?.warning) && (
        <div className="error" role="alert">
          {problem || data.warning}
        </div>
      )}
      {data && !rows.length && (
        <div className="logEmpty">{errors ? '没有错误记录' : '暂无连接日志'}</div>
      )}
      {!!rows.length && (
        <ol key={id + errors} className="logRows" aria-label="连接记录" tabIndex={0}>
          {rows.map((item, index) => {
            const date = new Date(item.at)
            return (
              <li
                key={item.id + ':' + item.at + ':' + (rows.length - index)}
                data-error={!!item.reason}
              >
                <time dateTime={date.toISOString()} title={date.toLocaleString()}>
                  {[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':')}
                </time>
                <div>
                  <div className="logMessage">{summary(item)}</div>
                  {item.detail && <div className="logDetail">{item.detail}</div>}
                  {item.hint && <div className="logHint">{item.hint}</div>}
                  {item.request && (
                    <div className="logRequest">
                      <code>{item.request}</code>
                      {duration(item)}
                    </div>
                  )}
                  <div className="logMeta">
                    {[
                      date.getMonth() + 1 + ' 月 ' + date.getDate() + ' 日',
                      !id && label(item.id),
                      item.reason && stages[item.stage],
                      ...ports(item),
                      !item.request && duration(item),
                      exit(item),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    {item.reason && <code>{item.reason}</code>}
                  </div>
                  {item.reason && (
                    <RemoteCheck
                      item={item}
                      seconds={waitSeconds(desk.preferences.connectionTimeout)}
                      onError={setProblem}
                    />
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

export function ConnectionLogDialog({ desk }) {
  const dialog = useRef()
  const close = () => desk.showLog(null)
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="localDialog logDialog"
      aria-label="连接日志"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="row">
        <b>连接日志</b>
        <div className="spacer" />
        <button className="icon" aria-label="关闭日志" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <ConnectionLog desk={desk} initial={desk.log} />
    </dialog>
  )
}
