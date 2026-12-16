import { Button } from '@/components/ui/button'
import runner from './approval-runner.cjs'
import { useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import ruleFunctions from '../desktop/approval-rules.cjs'
const { normalizeRules, directoryRoot } = ruleFunctions

export function useQuickApproval({
  api,
  d,
  online,
  directory,
  rules,
  attempts,
  record,
  reconcile,
  update,
}) {
  const jobs = useRef(new Map())
  useLayoutEffect(() => {
    const requests = Object.values(d.permission).flat()
    if (online && d.live && d.ready) {
      const current = new Set(requests.map((item) => runner.keyOf(directory, item)))
      for (const [key, state] of attempts) {
        if ((state.done || state.failed) && key.startsWith(directory + '\0') && !current.has(key))
          attempts.delete(key)
      }
    }
    const pending = online && d.live && rules.enabled ? requests : []
    const sessions = new Set(d.session.filter((s) => s.directory === directory).map((s) => s.id))
    const wanted = new Map(
      pending
        .filter((item) => sessions.has(item.sessionID))
        .map((item) => [runner.keyOf(directory, item), item]),
    )
    for (const [key, job] of jobs.current) {
      if (
        !wanted.has(key) ||
        job.rules !== rules ||
        job.api !== api ||
        job.snapshot !== JSON.stringify(wanted.get(key))
      ) {
        job.cancel()
        jobs.current.delete(key)
      }
    }
    for (const [key, item] of wanted) {
      if (attempts.has(key)) continue
      const job = runner.startApproval({
        api,
        item,
        directory,
        rules,
        attempts,
        record,
        reconcile,
        update,
      })
      if (job)
        jobs.current.set(key, Object.assign(job, { rules, api, snapshot: JSON.stringify(item) }))
    }
  })
  useLayoutEffect(
    () => () => {
      for (const job of jobs.current.values()) job.cancel()
      jobs.current.clear()
    },
    [],
  )
}

export default function QuickApproval({ rules, seed, save, close, records }) {
  const [form, setForm] = useState(() => ({
    ...normalizeRules(rules),
    enabled: seed ? true : rules.enabled === true,
    reviewCommands: (rules.reviewCommands || []).join('\n'),
    directories: [
      ...new Set([
        ...(rules.directories || []),
        ...(seed?.permission === 'external_directory' && !rules.allExternalDirectories
          ? (seed.patterns || []).map(directoryRoot).filter(Boolean)
          : []),
      ]),
    ].join('\n'),
    commands: [
      ...new Set([
        ...(rules.commands || []),
        ...(['bash', 'shell'].includes(seed?.permission) &&
        seed.metadata?.command &&
        !/[\r\n]/.test(seed.metadata.command)
          ? [seed.metadata.command]
          : []),
      ]),
    ].join('\n'),
  }))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const field = (key, value) => setForm((p) => ({ ...p, [key]: value }))
  const lines = (value) =>
    value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  async function submit(event) {
    event.preventDefault()
    setError('')
    try {
      const value = normalizeRules({
        ...form,
        directories: lines(form.directories),
        commands: lines(form.commands),
        reviewCommands: lines(form.reviewCommands),
      })
      setSaving(true)
      await save(value)
      close()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="overlay" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <section className="quick-settings" role="dialog" aria-label="快速批准">
        <header className="row">
          <h3>快速批准</h3>
          <div className="spacer" />
          <button type="button" className="icon" aria-label="关闭快速批准" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <form onSubmit={submit}>
          <div className="quick-body">
            <label className="choice">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => field('enabled', e.target.checked)}
              />
              启用快速批准
            </label>
            <p>规则仅用于此连接。匹配后自动回复“允许一次”，未匹配的请求保留手动确认。</p>
            <label className="choice">
              <input
                type="checkbox"
                checked={form.development}
                onChange={(e) => field('development', e.target.checked)}
              />
              自动批准常用开发操作
            </label>
            <small>
              查看、搜索、创建和编辑文件，Git
              查询，构建、测试与包管理。脚本和别名可能间接执行危险操作。
            </small>
            <label className="choice">
              <input
                type="checkbox"
                checked={form.allExternalDirectories}
                onChange={(e) => field('allExternalDirectories', e.target.checked)}
              />
              自动批准所有外部目录
            </label>
            {!form.allExternalDirectories && (
              <label>
                自动批准的外部目录
                <textarea
                  aria-label="自动批准的外部目录"
                  rows={3}
                  placeholder="每行一个绝对路径，包含其子目录"
                  value={form.directories}
                  onChange={(e) => field('directories', e.target.value)}
                />
              </label>
            )}
            <label className="choice">
              <input
                type="checkbox"
                checked={form.readOnlyCommands}
                onChange={(e) => field('readOnlyCommands', e.target.checked)}
              />
              自动批准常用查询命令
            </label>
            <small>
              pwd、ls 和 git status、diff、log、branch 的常用查询参数。组合命令仍需确认。
            </small>
            <label>
              自动批准的完整命令
              <textarea
                aria-label="自动批准的完整命令"
                rows={3}
                placeholder="每行一条，完整匹配"
                value={form.commands}
                onChange={(e) => field('commands', e.target.value)}
              />
            </label>
            <label>
              始终审核的命令
              <textarea
                aria-label="始终审核的命令"
                rows={3}
                placeholder="每行一条，如 npm install *"
                value={form.reviewCommands}
                onChange={(e) => field('reviewCommands', e.target.value)}
              />
            </label>
            <small>
              命令默认完整匹配，末尾加空格和 *
              可匹配后续参数。始终审核、高危操作和复杂命令优先交给你确认。
            </small>
            {!!records.length && (
              <details>
                <summary>本次运行记录（{records.length}）</summary>
                <ul>
                  {records.map((r, i) => (
                    <li key={i}>
                      {r.permission} · {r.state}
                      {r.rule ? ' · ' + r.rule : ''}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </div>
          <footer className="row end">
            <Button variant="ghost" type="button" onClick={close}>
              取消
            </Button>
            <Button type="submit" disabled={saving}>
              保存规则
            </Button>
          </footer>
        </form>
      </section>
    </div>
  )
}
