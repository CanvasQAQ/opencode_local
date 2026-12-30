import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronRight, LoaderCircle, Stethoscope, X } from 'lucide-react'
import './connect.css'
import ServiceMenu, { serviceProgress } from './ServiceMenu'

const initial = (p = {}) => ({
  id: p.id,
  alias: p.alias || '',
  host: p.host ?? '',
  user: p.user ?? '',
  sshPort: p.sshPort ?? '',
  port: p.autoPort ? '' : (p.port ?? ''),
  prefix: p.prefix ?? '',
  startService: p.startService !== false,
  auto: p.auto !== false,
})

export default function Connect({
  desk,
  selected,
  phase,
  error,
  clearError,
  onConnect,
  onService,
  onCancel,
}) {
  const modal = !!desk.active
  const dialog = useRef()
  const [form, set] = useState(() => initial(selected))
  const [advanced, expand] = useState(!!selected)
  const hostInput = useRef(null)
  const [stopped, setStopped] = useState(null)
  const progress = serviceProgress[phase]
  const busy = !!progress || phase === 'connecting' || phase === 'reconnecting'
  useLayoutEffect(() => {
    if (!modal) return
    const el = dialog.current
    el.showModal()
    hostInput.current.focus()
    return () => el.close()
  }, [modal])
  function dismiss() {
    if (progress) return
    if (busy) onCancel()
    desk.openForm(false)
  }
  const saved = selected
  const sameLogin =
    saved &&
    saved.host === form.host.trim() &&
    (saved.user || '') === form.user.trim() &&
    Number(saved.sshPort || 0) === Number(form.sshPort)
  const lastPort = sameLogin ? saved.port : null
  const servicePort = form.port || lastPort
  const isStopped =
    (sameLogin && saved.stopped && Number(servicePort) === saved.port) ||
    (stopped &&
      stopped.host === form.host &&
      stopped.user === form.user &&
      Number(stopped.sshPort) === Number(form.sshPort) &&
      Number(stopped.port) === Number(servicePort))
  async function control(action) {
    const invalid = hostInput.current.form.querySelector(
      action === 'stop' ? 'input:not([name="prefix"]):invalid' : 'input:invalid',
    )
    if (invalid) return invalid.reportValidity()
    const result = await onService(action, form)
    if (result?.stopped) setStopped({ ...form, port: servicePort })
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
    onConnect(form)
  }
  const content = (
    <div className="con-page">
      <main className="con-layout">
        <form className="con-form" autoComplete="off" onSubmit={submit}>
          <div className="con-heading row">
            <h1>{selected ? '编辑主机' : modal ? '添加主机' : '连接到服务器'}</h1>
            <div className="spacer" />
            <ServiceMenu
              profile={{ ...form, port: servicePort, autoPort: !form.port }}
              status={{ phase: !busy && isStopped ? 'stopped' : phase, error }}
              disabled={busy || !form.host.trim()}
              onAction={control}
            />
            {modal && (
              <button
                type="button"
                className="icon"
                disabled={!!progress}
                aria-label="返回工作区"
                title="返回工作区"
                onClick={dismiss}
              >
                <X size={16} />
              </button>
            )}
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
            <div className="row">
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
              <div className="spacer" />
              <button
                type="button"
                className="con-details"
                disabled={!form.host.trim()}
                title="按当前设置只读检查连接，不启动或停止服务"
                onClick={() => desk.diagnose(form, error ? desk.errorLogID : undefined)}
              >
                <Stethoscope size={14} />
                连接排障
              </button>
            </div>
            {advanced && (
              <div className="con-settings">
                <label>
                  显示名称
                  <Input {...input('alias')} maxLength={64} placeholder="可选，例如 开发机" />
                </label>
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
                {toggle('auto', '允许启动时自动连接')}
              </div>
            )}
          </fieldset>
          {saved && (!sameLogin || (form.port && Number(form.port) !== saved.port)) && (
            <small className="newProfile">
              更改 SSH 地址、账号或服务端口后会新建连接，原有项目和记录将保留。
            </small>
          )}
          {error && (
            <div className="con-error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="logLink"
                onClick={() => desk.showLog(desk.errorLogID, form)}
              >
                查看日志
              </button>
            </div>
          )}
          {!busy && !error && isStopped && <small role="status">服务已停止</small>}
          {busy ? (
            <div className="con-loading" role="status">
              <LoaderCircle size={15} />
              {progress || '正在连接…'}
              <button
                type="button"
                className="logLink"
                onClick={() => desk.showLog(desk.connecting || '', form)}
              >
                查看日志
              </button>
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
  if (!modal) return content
  return (
    <dialog
      ref={dialog}
      className="connectDialog"
      aria-label={selected ? '编辑主机' : '添加主机'}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        dismiss()
      }}
    >
      {content}
    </dialog>
  )
}
