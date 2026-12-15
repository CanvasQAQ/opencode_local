import React, { useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  LoaderCircle,
  Monitor,
  Moon,
  Pencil,
  Plus,
  Server,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import './connect.css'

const modes = [
  ['system', '跟随系统', Monitor],
  ['light', '浅色', Sun],
  ['dark', '深色', Moon],
]
const accountFields = ['host', 'user', 'sshPort', 'port', 'username']
const initial = (p = {}) => ({
  id: p.id,
  host: p.host ?? '',
  user: p.user ?? '',
  sshPort: p.sshPort ?? '',
  port: p.port ?? 4096,
  username: p.username ?? 'opencode',
  password: '',
  prefix: '',
  startService: !!p.startService,
  trustConfiguredModels: !!p.trustConfiguredModels,
  auto: !!p.auto,
  clearSecrets: false,
})

function Mark() {
  return (
    <svg
      width="23"
      height="23"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d="m12 2 9 5v10l-9 5-9-5V7L12 2Z" />
      <path d="m3 7 9 5 9-5M12 12v10M7.5 4.5l9 5v5" />
    </svg>
  )
}

export default function Connect({
  profiles = [],
  phase,
  error,
  onConnect,
  onForget,
  onCancel,
  theme = 'system',
  onTheme,
}) {
  const [form, set] = useState(() => initial(profiles[0]))
  const [advanced, expand] = useState(false)
  const [remove, ask] = useState(null)
  const busy = phase === 'connecting' || phase === 'reconnecting'
  const saved = profiles.find((p) => p.id === form.id)
  const retained = saved?.hasSecret && !form.clearSecrets
  const reset = (p, edit = false) => {
    set(initial(p))
    ask(null)
    expand(edit)
  }
  function update(name, value) {
    set((prev) => {
      const next = { ...prev, [name]: value }
      // Switching destination must never carry typed or stored credentials.
      if (accountFields.includes(name)) {
        next.prefix = ''
        next.password = ''
        next.clearSecrets = true
        if (saved) {
          next.auto = false
          next.trustConfiguredModels = false
        }
      }
      if (name === 'startService' && !value) next.prefix = ''
      return next
    })
  }
  const input = (name) => ({ name, value: form[name], onChange: (e) => update(name, e.target.value) })
  const toggle = (name, label) => (
    <label className="con-check">
      <input
        type="checkbox"
        name={name}
        checked={form[name]}
        onChange={(e) => update(name, e.target.checked)}
      />
      {label}
    </label>
  )
  const submit = (event) => {
    event.preventDefault()
    if (busy) return
    if (form.startService && !form.prefix.trim() && !(retained && saved?.startService)) {
      expand(true)
      requestAnimationFrame(() => document.querySelector('.con-page input[name="prefix"]')?.reportValidity())
      return
    }
    ask(null)
    onConnect(form)
  }
  return (
    <div className="con-page">
      <header className="con-mast">
        <div className="con-brand">
          <Mark />
          Chamber Local
        </div>
        <div className="con-modes" role="group" aria-label="外观">
          {modes.map(([id, label, Icon]) => (
            <button
              key={id}
              title={label}
              aria-label={label}
              aria-pressed={theme === id}
              onClick={() => onTheme(id)}
            >
              <Icon size={15} />
            </button>
          ))}
        </div>
      </header>
      <main className={'con-layout' + (profiles.length ? ' con-history' : '')}>
        {!!profiles.length && (
          <section className="con-recents">
            <div className="con-caption">
              最近连接
              <button aria-label="新建连接" title="新建连接" disabled={busy} onClick={() => reset()}>
                <Plus size={16} />
              </button>
            </div>
            <div className="con-list">
              {profiles.map((p) => {
                const title = (p.user ? p.user + '@' : '') + p.host
                return (
                  <div key={p.id} className={'con-entry' + (p.id === form.id ? ' con-current' : '')}>
                    {remove === p.id ? (
                      <>
                        <span className="con-name" role="alert" title={title}>
                          移除 {title}？
                        </span>
                        <button title="取消移除" aria-label="取消移除" onClick={() => ask(null)}>
                          <X size={15} />
                        </button>
                        <button
                          className="con-danger"
                          title="确认移除"
                          aria-label="确认移除"
                          onClick={() => {
                            if (form.id === p.id) reset(profiles.find((q) => q.id !== p.id))
                            ask(null)
                            onForget(p.id)
                          }}
                        >
                          <Check size={15} />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="con-direct"
                          title={'连接 ' + title + ' · ' + p.port}
                          disabled={busy}
                          onClick={() => {
                            reset(p)
                            onConnect(initial(p))
                          }}
                        >
                          <Server size={15} />
                          <span className="con-name">
                            {title}
                            <small>端口 {p.port}</small>
                          </span>
                        </button>
                        <button
                          title="编辑连接"
                          aria-label={'编辑 ' + title}
                          disabled={busy}
                          onClick={() => reset(p, true)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          title="移除连接"
                          aria-label={'移除 ' + title}
                          disabled={busy}
                          onClick={() => ask(p.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        )}
        <form className="con-form" autoComplete="off" onSubmit={submit}>
          <h1>连接到服务器</h1>
          <fieldset disabled={busy}>
            <label>
              SSH 主机
              <input
                {...input('host')}
                spellCheck={false}
                required
                maxLength={253}
                autoFocus={!form.host}
                placeholder="主机名、IP 地址或 SSH 别名"
              />
            </label>
            <div className="con-pair">
              <label>
                SSH 用户名
                <input {...input('user')} maxLength={128} spellCheck={false} placeholder="使用 SSH 配置" />
              </label>
              <label>
                服务端口
                <input {...input('port')} aria-label="服务端口" type="number" min="1" max="65535" required />
              </label>
            </div>
            <button
              type="button"
              className="con-details"
              aria-expanded={advanced}
              onClick={() => expand(!advanced)}
            >
              <ChevronRight size={14} />
              高级设置
            </button>
            {advanced && (
              <div className="con-settings">
                <div className="con-pair">
                  <label>
                    服务用户名
                    <input {...input('username')} maxLength={128} spellCheck={false} placeholder="opencode" />
                  </label>
                  <label>
                    SSH 端口
                    <input {...input('sshPort')} type="number" min="1" max="65535" placeholder="默认" />
                  </label>
                </div>
                <label>
                  服务密码
                  <input
                    {...input('password')}
                    autoComplete="new-password"
                    maxLength={2048}
                    type="password"
                    placeholder={retained ? '留空保留原设置' : '可选，非 SSH 密码'}
                  />
                </label>
                {toggle('startService', '服务未运行时自动启动')}
                {form.startService && (
                  <label>
                    启动前缀
                    <input
                      {...input('prefix')}
                      autoComplete="new-password"
                      type="password"
                      maxLength={512}
                      required={!(retained && saved?.startService)}
                      pattern="\S+"
                      title="仅填写一个程序名或绝对路径"
                      placeholder={
                        retained && saved?.startService ? '留空保留原设置' : '仅填程序名或绝对路径'
                      }
                    />
                  </label>
                )}
                {retained && (
                  <button
                    type="button"
                    className="con-clear"
                    onClick={() => set({ ...form, clearSecrets: true, prefix: '', password: '' })}
                  >
                    清除已保存的密码和前缀
                  </button>
                )}
                {toggle('trustConfiguredModels', '使用服务端完整模型列表')}
                {toggle('auto', '启动应用时自动连接')}
              </div>
            )}
          </fieldset>
          {error && (
            <div className="con-error" role="alert">
              {error}
            </div>
          )}
          {busy ? (
            <div className="con-loading">
              <LoaderCircle size={15} />
              正在连接…
              <button type="button" onClick={onCancel}>
                取消
              </button>
            </div>
          ) : (
            <button type="submit" className="con-submit" disabled={!form.host.trim()}>
              连接
              <ArrowRight size={15} />
            </button>
          )}
        </form>
      </main>
    </div>
  )
}
