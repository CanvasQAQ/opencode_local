import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import ruleFunctions from '../desktop/approval-rules.cjs'
const { normalizeRules, matchApproval, directoryRoot } = ruleFunctions

export function useQuickApproval({
  api,
  d,
  online,
  directory,
  rules,
  attempts,
  record,
  reconcile,
}) {
  const pending = Object.values(d.permission).flat()
  const revision = pending
    .map((p) => p.id + ':' + p.sessionID)
    .sort()
    .join('|')
  const sessions = d.session
    .map((s) => s.id)
    .sort()
    .join('|')
  const generation = useRef(0)
  useEffect(() => {
    const token = ++generation.current
    if (!online || !d.live || !rules.enabled) return
    let cancelled = false
    const valid = () => !cancelled && generation.current === token
    async function approve() {
      for (const item of pending) {
        const key = directory + '\0' + item.id
        if (!d.session.some((s) => s.id === item.sessionID && s.directory === directory)) continue
        if (!matchApproval(item, rules) || attempts.has(key)) continue
        attempts.set(key, 'checking')
        try {
          const current = (await api('/permission', { signal: AbortSignal.timeout(12000) })).find(
            (p) => p.id === item.id && p.sessionID === item.sessionID,
          )
          if (!valid()) {
            attempts.delete(key)
            return
          }
          const match = current && matchApproval(current, rules)
          if (!match) {
            attempts.delete(key)
            continue
          }
          attempts.set(key, 'submitted')
          await api('/permission/' + item.id + '/reply', {
            method: 'POST',
            body: { reply: 'once' },
            signal: AbortSignal.timeout(15000),
          })
          record({
            id: item.id,
            permission: item.permission,
            rule: match.label,
            state: '已自动批准',
          })
          if (valid()) await reconcile()
        } catch (error) {
          // A response may be lost after submission. Keep the card available for
          // manual handling, and never automatically submit this request again.
          attempts.set(key, 'failed')
          record({ id: item.id, permission: item.permission, state: error.message })
        }
      }
    }
    void approve()
    return () => {
      cancelled = true
    }
  }, [online, d.live, d.ready, sessions, revision, rules, api])
}

export default function QuickApproval({ rules, seed, save, close, records }) {
  const [form, setForm] = useState(() => ({
    ...normalizeRules(rules),
    enabled: seed ? true : rules.enabled === true,
    directories: [
      ...new Set([
        ...(rules.directories || []),
        ...(seed?.permission === 'external_directory'
          ? (seed.patterns || []).map(directoryRoot).filter(Boolean)
          : []),
      ]),
    ].join('\n'),
    commands: [
      ...new Set([
        ...(rules.commands || []),
        ...(['bash', 'shell'].includes(seed?.permission) && seed.metadata?.command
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
            <button type="button" onClick={close}>
              取消
            </button>
            <button className="primary" disabled={saving}>
              保存规则
            </button>
          </footer>
        </form>
      </section>
    </div>
  )
}
