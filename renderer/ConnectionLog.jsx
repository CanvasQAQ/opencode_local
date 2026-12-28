import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy, Trash2, X } from 'lucide-react'
import { hostName } from './sessions.mjs'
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
        item.reason,
        summary(item),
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
  const [copied, setCopied] = useState(false)
  const [problem, setProblem] = useState('')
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
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  const entries = data?.entries || []
  const ids = new Set(entries.map((item) => item.id))
  if (id) ids.add(id)
  function label(key) {
    const host = desk.hosts.get(key)
    return host ? host.profile.alias || hostName(host) : '未保存的主机 · ' + key.slice(0, 6)
  }
  const rows = entries
    .filter((item) => (!id || item.id === id) && (!errors || item.reason))
    .reverse()
  async function copy() {
    try {
      await navigator.clipboard.writeText(copyText(rows))
      setProblem('')
      setCopied(true)
    } catch {
      setProblem('复制失败，请检查剪贴板权限')
    }
  }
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
        <button
          disabled={!rows.length}
          onClick={copy}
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
              <li key={entries.length - index} data-error={!!item.reason}>
                <time dateTime={date.toISOString()} title={date.toLocaleString()}>
                  {[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':')}
                </time>
                <div>
                  <div className="logMessage">{summary(item)}</div>
                  <div className="logMeta">
                    {item.reason && <code>{item.reason}</code>}
                    {[
                      date.getMonth() + 1 + ' 月 ' + date.getDate() + ' 日',
                      !id && label(item.id),
                      item.reason && stages[item.stage],
                      ...ports(item),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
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
