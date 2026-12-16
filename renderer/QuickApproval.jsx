import { Button } from '@/components/ui/button'
import runner from './approval-runner.cjs'
import { useLayoutEffect, useRef, useState } from 'react'
import { X, ChevronRight, Plus, ShieldCheck } from 'lucide-react'
import './approval.css'
import ruleFunctions from '../desktop/approval-rules.cjs'
const { normalizeRules, directoryRoot, commandSuggestions, matchApproval } = ruleFunctions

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

const lines = (value) =>
  value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
const merge = (items) => [...new Set(items)].join('\n')
function readForm(form) {
  return normalizeRules({
    ...form,
    directories: lines(form.directories),
    commands: lines(form.commands),
    reviewCommands: lines(form.reviewCommands),
  })
}

function Toggle({ label, detail, checked, change }) {
  return (
    <label className="ruleToggle">
      <span>
        {label}
        {detail && <small>{detail}</small>}
      </span>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(e) => change(e.target.checked)}
      />
    </label>
  )
}

export default function QuickApproval({ rules, seed, save, close, records }) {
  const shell = ['bash', 'shell'].includes(seed?.permission)
  const original = shell ? seed.metadata?.command || '' : ''
  const [sample, setSample] = useState(original)
  const [form, setForm] = useState(() => {
    const suggestion = commandSuggestions(original)
    return {
      ...normalizeRules(rules),
      enabled: !!seed || rules.enabled,
      reviewCommands: merge(rules.reviewCommands || []),
      directories: merge([
        ...(rules.directories || []),
        ...(seed?.permission === 'external_directory' && !rules.allExternalDirectories
          ? (seed.patterns || []).map(directoryRoot).filter(Boolean)
          : []),
      ]),
      commands: merge([
        ...(rules.commands || []),
        ...(suggestion && !suggestion.compound ? suggestion.exact : []),
      ]),
    }
  })
  const dialog = useRef()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState(shell ? '命令' : '常规')
  const field = (key, value) => setForm((p) => ({ ...p, [key]: value }))
  const toggle = (key, label, detail) => (
    <Toggle {...{ label, detail }} checked={form[key]} change={(v) => field(key, v)} />
  )
  const area = (key, label, hint, rows = 3) => (
    <label className="ruleField">
      {label}
      <textarea
        aria-label={label}
        rows={rows}
        spellCheck={false}
        placeholder={hint}
        value={form[key]}
        onChange={(e) => field(key, e.target.value)}
      />
    </label>
  )
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  async function submit(event) {
    event.preventDefault()
    setError('')
    try {
      const value = readForm(form)
      setSaving(true)
      await save(value)
      close()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }
  const suggestion = commandSuggestions(sample)
  const prefixes = suggestion?.prefixes.filter((p) => !lines(form.commands).includes(p)) || []
  function preview() {
    if (!suggestion) return '含敏感操作或暂不支持的语法，需手动确认'
    if (!form.enabled) return '快速批准已关闭'
    if (suggestion.compound && !form.compound) return '需开启「逐条检查组合命令」'
    try {
      const request =
        original && sample === original
          ? seed
          : { permission: 'bash', patterns: [sample], metadata: { command: sample } }
      const current = readForm(form)
      if (matchApproval(request, current)) return '匹配，保存后可自动批准'
      const missing = suggestion.exact.find(
        (command) =>
          !matchApproval(
            { permission: 'bash', patterns: [command], metadata: { command } },
            current,
          ),
      )
      return missing ? '需手动确认 · ' + missing : '未全部匹配，需手动确认'
    } catch (e) {
      return e.message
    }
  }
  function add(prefix) {
    const old = lines(form.commands)
    const exact = suggestion.exact.filter(
      (c) => c === prefix.slice(0, -2) || c.startsWith(prefix.slice(0, -1)),
    )
    const remove =
      original === sample && !suggestion.compound && !(rules.commands || []).includes(original)
    field('commands', merge([...old.filter((c) => !remove || !exact.includes(c)), prefix]))
  }
  return (
    <dialog
      className="approvalSettings"
      ref={dialog}
      aria-label="快速批准"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form onSubmit={submit}>
        <header className="row">
          <ShieldCheck size={18} />
          <h3>快速批准</h3>
          <div className="spacer" />
          {toggle('enabled', '启用快速批准')}
          <button type="button" className="icon" aria-label="关闭快速批准" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <nav aria-label="快速批准设置">
          {['常规', '命令', '记录'].map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={tab === name}
              onClick={() => setTab(name)}
            >
              {name}
            </button>
          ))}
        </nav>
        <div className="rulesBody" key={tab}>
          {tab === '常规' && (
            <>
              {toggle(
                'development',
                '自动批准常用开发操作',
                '文件读写、Git 查询、构建、测试和包管理。脚本和别名可能有副作用。',
              )}
              {toggle(
                'readOnlyCommands',
                '自动批准常用查询命令',
                '仅匹配 pwd、ls 和部分 Git 查询参数。',
              )}
              {toggle(
                'allExternalDirectories',
                '自动批准所有外部目录',
                '关闭后仅允许指定目录及其子目录。',
              )}
              {!form.allExternalDirectories &&
                area('directories', '自动批准的外部目录', '每行一个绝对路径')}
              <button type="button" className="ruleLink" onClick={() => setTab('命令')}>
                命令前缀与多行匹配
                <ChevronRight size={15} />
              </button>
            </>
          )}
          {tab === '命令' && (
            <>
              {toggle(
                'compound',
                '逐条检查组合命令',
                '支持换行、续行、&& 和常用 env 前缀。每条都匹配才批准。',
              )}
              <details className="ruleBuilder" open={!!original}>
                <summary>从命令提取规则</summary>
                <textarea
                  aria-label="待检查的命令"
                  rows={3}
                  value={sample}
                  spellCheck={false}
                  placeholder={'env CI=1 npm run test -- src/a\ngit status --short'}
                  onChange={(e) => setSample(e.target.value)}
                />
                {!!sample.trim() && <small role="status">{preview()}</small>}
                <div className="ruleChoices">
                  {prefixes.map((prefix) => (
                    <button
                      type="button"
                      key={prefix}
                      title={'添加前缀 ' + prefix}
                      onClick={() => add(prefix)}
                    >
                      <Plus size={13} />
                      <code>{prefix}</code>
                    </button>
                  ))}
                  {suggestion &&
                    suggestion.exact.some((s) => !lines(form.commands).includes(s)) && (
                      <button
                        type="button"
                        onClick={() =>
                          field('commands', merge([...lines(form.commands), ...suggestion.exact]))
                        }
                      >
                        添加精确规则
                      </button>
                    )}
                </div>
              </details>
              {area('commands', '自动批准的命令', 'npm run test *\nexample-tool check *')}
              <small>每行一条。末尾加空格和 * 匹配可变参数，否则完整匹配。</small>
              {area('reviewCommands', '始终审核的命令', 'npm install *', 2)}
              <small>始终审核优先。删除、重定向、管道和命令替换保留手动确认。</small>
            </>
          )}
          {tab === '记录' &&
            (!records.length ? (
              <p className="dim">本次运行还没有批准记录</p>
            ) : (
              [...records].reverse().map((r, i) => (
                <div className="ruleRecord" key={i}>
                  <div className="row">
                    {r.permission}
                    <div className="spacer" />
                    {r.state}
                  </div>
                  {r.rule && <code>{r.rule}</code>}
                </div>
              ))
            ))}
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <footer className="row">
          <small>仅此连接 · 匹配后回复「允许一次」</small>
          <div className="spacer" />
          <Button variant="ghost" type="button" onClick={close}>
            取消
          </Button>
          <Button type="submit" disabled={saving}>
            保存规则
          </Button>
        </footer>
      </form>
    </dialog>
  )
}
