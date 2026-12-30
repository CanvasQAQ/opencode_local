import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, CircleAlert, CircleX, Copy, LoaderCircle, Minus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import './connection-test.css'

let nextID = 0
const states = {
  ok: [Check, '通过'],
  running: [LoaderCircle, '进行中'],
  skipped: [Minus, '跳过'],
  warning: [CircleAlert, '需核对'],
  error: [CircleX, '失败'],
  cancelled: [Minus, '已取消'],
}
const elapsed = (ms) =>
  ms == null ? '' : ms < 1000 ? ms + ' ms' : Number((ms / 1000).toFixed(2)) + ' 秒'

function RunningTime() {
  const [seconds, update] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const timer = setInterval(() => update(Math.round((performance.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return seconds ? seconds + ' 秒' : null
}

export default function ConnectionTest({ desk, target }) {
  const dialog = useRef()
  const list = useRef()
  const current = useRef()
  const [run, rerun] = useState(0)
  const [report, show] = useState()
  const [preview, toggle] = useState(false)
  const [copied, copiedReport] = useState(false)
  const [problem, warn] = useState('')
  const [stopping, stop] = useState(false)
  const running = !report || report.result === 'running'
  const { desktop } = desk
  useLayoutEffect(() => {
    const el = list.current
    if (running && el && el.scrollHeight > el.clientHeight)
      el.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }, [report?.steps?.length, running])
  function cancel() {
    if (current.current) void desktop.cancelDiagnostic(current.current).catch(() => {})
  }
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    const id = ++nextID
    current.current = id
    const update = (data) => {
      if (current.current !== id) return
      if (data?.error || !data?.result)
        show({ result: 'error', summary: data?.error || '无法运行连接排障，请重试。' })
      else show(data)
    }
    void desktop
      .diagnose({ id, ...target }, update)
      .then(update, () => update(null))
      .finally(() => {
        if (current.current === id) current.current = null
      })
    return () => {
      cancel()
      current.current = null
    }
  }, [desktop, target, run])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => copiedReport(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  function restart() {
    warn('')
    toggle(false)
    stop(false)
    copiedReport(false)
    show(null)
    rerun(run + 1)
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(report.text)
      warn('')
      copiedReport(true)
    } catch {
      warn('复制失败，请从报告原文中手动复制。')
      toggle(true)
    }
  }
  const close = () => desk.diagnose(null)
  return (
    <dialog
      ref={dialog}
      className="localDialog connectionTest"
      aria-label="连接排障"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="row">
        <b>连接排障</b>
        <div className="spacer" />
        <button aria-label="关闭排障" className="icon" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="testSummary" role="status">
        {running
          ? stopping
            ? '正在取消测试…'
            : '正在检查连接。仅使用临时连接，不启动或停止服务。'
          : report.summary}
      </div>
      {preview ? (
        <pre className="testReport" tabIndex={0} aria-label="报告原文">
          {report.text}
        </pre>
      ) : (
        <ol ref={list} className="testSteps" aria-label="排障步骤" tabIndex={0}>
          {report?.steps?.map(({ stage, state, title, description, durationMs }, i) => {
            const [Icon, status] = states[state]
            return (
              <li key={stage + i} data-state={state}>
                <Icon aria-label={status} size={15} className={state === 'running' ? 'spin' : ''} />
                <div>
                  <b>{title}</b>
                  {description && <div>{description}</div>}
                </div>
                <span>{state === 'running' ? <RunningTime /> : elapsed(durationMs)}</span>
              </li>
            )
          })}
        </ol>
      )}
      {problem && (
        <div className="error" role="alert">
          {problem}
        </div>
      )}
      <footer className="row">
        {report?.text && !running && (
          <button className="testToggle" onClick={() => toggle(!preview)}>
            {preview ? '查看步骤' : '查看报告原文'}
          </button>
        )}
        <div className="spacer" />
        {running ? (
          <Button
            variant="neutral"
            size="sm"
            disabled={stopping}
            onClick={() => {
              stop(true)
              cancel()
            }}
          >
            取消测试
          </Button>
        ) : (
          <>
            <Button variant="neutral" size="sm" onClick={restart}>
              重新测试
            </Button>
            {report?.text && (
              <Button
                size="sm"
                onClick={copy}
                aria-label="复制排障报告"
                title="仅复制本次排障和关联的脱敏日志"
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span role="status">{copied ? '已复制' : '复制排障报告'}</span>
              </Button>
            )}
          </>
        )}
      </footer>
    </dialog>
  )
}
