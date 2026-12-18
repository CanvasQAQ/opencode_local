import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useRef, useState } from 'react'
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
import mark from '../assets/mark.svg'
import { PluginButton } from './Plugins'
import ServiceMenu, { serviceProgress } from './ServiceMenu'

const modes = [
  ['system', '跟随系统', Monitor],
  ['light', '浅色', Sun],
  ['dark', '深色', Moon],
]
const initial = (p = {}) => ({
  id: p.id,
  host: p.host ?? '',
  user: p.user ?? '',
  sshPort: p.sshPort ?? '',
  port: p.autoPort ? '' : (p.port ?? ''),
  prefix: p.prefix ?? '',
  startService: p.startService !== false,
  auto: p.auto !== false,
})

export default function Connect({
  profiles = [],
  phase,
  error,
  clearError,
  onConnect,
  onService,
  onForget,
  onCancel,
  theme = 'system',
  onTheme,
}) {
  const [form, set] = useState(() => initial(profiles[0]))
  const [advanced, expand] = useState(!!profiles[0]?.prefixUnavailable)
  const hostInput = useRef(null)
  const [remove, ask] = useState(null)
  const [stopped, setStopped] = useState(null)
  const progress = serviceProgress[phase]
  const busy = !!progress || phase === 'connecting' || phase === 'reconnecting'
  const saved = profiles.find((p) => p.id === form.id)
  const sameLogin =
    saved &&
    saved.host === form.host.trim() &&
    (saved.user || '') === form.user.trim() &&
    Number(saved.sshPort || 0) === Number(form.sshPort)
  const lastPort = sameLogin ? saved.port : null
  const servicePort = form.port || lastPort
  const isStopped =
    stopped === form || (sameLogin && saved.stopped && Number(servicePort) === saved.port)
  async function control(action) {
    const invalid = hostInput.current.form.querySelector(
      action === 'stop' ? 'input:not([name="prefix"]):invalid' : 'input:invalid',
    )
    if (invalid) return invalid.reportValidity()
    setStopped(null)
    const result = await onService(action, form)
    if (result?.stopped) setStopped(form)
  }
  const reset = (p, edit = false) => {
    clearError()
    set(initial(p))
    ask(null)
    expand(edit || !!p?.prefixUnavailable)
    if (!p || edit) hostInput.current.focus()
  }
  function update(name, value) {
    clearError()
    if (
      name === 'host' &&
      saved &&
      (form.user || form.sshPort || form.port || form.prefix || !form.startService)
    )
      expand(true)
    set((prev) => ({ ...prev, [name]: value }))
  }
  const input = (name) => ({
    name,
    value: form[name],
    onChange: (e) => update(name, e.target.value),
  })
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
    ask(null)
    onConnect(form)
  }
  return (
    <div className="con-page">
      <header className="con-mast">
        <div className="con-brand">
          <img src={mark} width="28" height="28" alt="" draggable="false" />
          OpenCode Local
        </div>
        <div className="row">
          <PluginButton />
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
        </div>
      </header>
      <main className={'con-layout' + (profiles.length ? ' con-history' : '')}>
        {!!profiles.length && (
          <section className="con-recents">
            <div className="con-caption">
              最近连接
              <button
                aria-label="新建连接"
                title="新建连接"
                disabled={busy}
                onClick={() => reset()}
              >
                <Plus size={16} />
              </button>
            </div>
            <div className="con-list">
              {profiles.map((p) => {
                const title = (p.user ? p.user + '@' : '') + p.host
                const detail = [
                  p.sshPort && 'SSH ' + p.sshPort,
                  p.port && 'OpenCode ' + p.port,
                  p.stopped && '已停止',
                ]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <div
                    key={p.id}
                    className={'con-entry' + (p.id === form.id ? ' con-current' : '')}
                  >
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
                          title={'连接 ' + title + ' · ' + detail}
                          disabled={busy}
                          onClick={() => {
                            reset(p)
                            onConnect(initial(p))
                          }}
                        >
                          <Server size={15} />
                          <span className="con-name">
                            {title}
                            {detail && <small>{detail}</small>}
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
          <div className="con-heading row">
            <h1>连接到服务器</h1>
            <div className="spacer" />
            <ServiceMenu
              compact
              profile={{ ...form, port: servicePort }}
              status={{ phase: !busy && isStopped && !error ? 'stopped' : phase }}
              disabled={busy || !form.host.trim()}
              onAction={control}
            />
          </div>
          <fieldset disabled={busy}>
            <label>
              SSH 主机
              <Input
                {...input('host')}
                ref={hostInput}
                spellCheck={false}
                required
                maxLength={253}
                autoFocus={!form.host}
                placeholder="主机名、IP 地址或 SSH 别名"
              />
            </label>
            <button
              type="button"
              className="con-details"
              aria-expanded={advanced}
              onClick={(e) => {
                const invalid = e.currentTarget.form.querySelector('.con-settings :invalid')
                if (invalid) return invalid.reportValidity()
                expand(!advanced)
              }}
            >
              <ChevronRight size={14} />
              高级设置
            </button>
            {advanced && (
              <div className="con-settings">
                <div className="con-pair">
                  <label>
                    SSH 用户名
                    <Input {...input('user')} maxLength={128} placeholder="使用 SSH 配置" />
                  </label>
                  <label>
                    SSH 端口
                    <Input
                      {...input('sshPort')}
                      type="number"
                      min="1"
                      max="65535"
                      placeholder="默认"
                    />
                  </label>
                </div>
                <div className="con-pair">
                  <label>
                    启动前缀
                    <Input
                      {...input('prefix')}
                      maxLength={512}
                      required={form.startService && !!saved?.prefixUnavailable}
                      pattern={form.startService ? '\\S+' : undefined}
                      title="仅填写一个程序名或绝对路径"
                      placeholder="留空直接启动 opencode"
                    />
                  </label>
                  <label>
                    OpenCode 端口
                    <Input
                      {...input('port')}
                      type="number"
                      min="1"
                      max="65535"
                      placeholder={lastPort ? '自动 · ' + lastPort : '自动'}
                    />
                  </label>
                </div>
                {toggle('startService', '服务未运行时自动启动')}
                {toggle('auto', '启动应用时自动连接')}
              </div>
            )}
          </fieldset>
          {error && (
            <div className="con-error" role="alert">
              {error}
            </div>
          )}
          {!busy && !error && isStopped && <small role="status">服务已停止</small>}
          {busy ? (
            <div className="con-loading" role="status">
              <LoaderCircle size={15} />
              {progress || '正在连接…'}
              {!progress && (
                <button type="button" onClick={onCancel}>
                  取消
                </button>
              )}
            </div>
          ) : (
            <Button size="lg" type="submit" className="con-submit" disabled={!form.host.trim()}>
              连接
              <ArrowRight size={15} />
            </Button>
          )}
        </form>
      </main>
    </div>
  )
}
