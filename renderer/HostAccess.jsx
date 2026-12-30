import { useId } from 'react'
import { ChevronRight, FileText, Globe, Shield, Terminal, TriangleAlert, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Modal } from './PluginManager'
import { hostLabel } from './sessions.mjs'
import './host-access.css'

function previewNames(names) {
  const unique = [...new Set(names)]
  return unique.slice(0, 2).join('、') + (unique.length > 2 ? '…' : '')
}

function Resources({ icon: Icon, title, preview, items, render }) {
  if (!items.length) return null
  const label = (
    <>
      <Icon size={15} aria-hidden="true" />
      <span>{title}</span>
      {items.length > 1 && <small>{items.length} 项</small>}
      <code>{preview}</code>
    </>
  )
  // A single short file path can be reviewed in full without a disclosure.
  if (!render && items.length === 1 && preview.length <= 36)
    return <div className="hostResource">{label}</div>
  return (
    <details>
      <summary className="hostResource">
        {label}
        <ChevronRight className="disclosureArrow" size={14} aria-hidden="true" />
      </summary>
      <ul>
        {items.map((item, index) => (
          <li key={index}>
            <code>{render ? render(item) : item}</code>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function HostAccessDialog({ prompt, answer }) {
  const { plugin } = prompt
  const { files, commands, requests } = plugin.host
  const description = useId()
  const close = () => answer(false)
  return (
    <Modal label="主机访问授权" className="hostAccess" close={close} aria-describedby={description}>
      <header className="row">
        <Shield size={17} aria-hidden="true" />
        <strong>主机访问授权</strong>
        <div className="spacer" />
        <button type="button" className="icon" aria-label="关闭授权窗口" onClick={close}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="hostAccessBody">
        <div id={description}>
          <div className="hostAccessPlugin">
            <bdi>{plugin.name}</bdi>
            <small>
              {plugin.id} · {plugin.version}
            </small>
          </div>
          <p>
            请求在后台访问 <bdi>{hostLabel(prompt)}</bdi>
          </p>
        </div>
        <div className="hostResources">
          <Resources icon={FileText} title="读取文件" items={files} preview={previewNames(files)} />
          <Resources
            icon={Terminal}
            title="执行命令"
            items={commands}
            preview={previewNames(commands.map((c) => c.program))}
            render={({ program, args }) => (
              <>
                <bdi>{/\s/.test(program) ? JSON.stringify(program) : program}</bdi>
                {args.map((arg, i) => (
                  <bdi key={i}> {JSON.stringify(arg)}</bdi>
                ))}
              </>
            )}
          />
          <Resources
            icon={Globe}
            title="网络请求"
            items={requests}
            preview={previewNames(requests.map((r) => new URL(r.url).host))}
            render={({ method, url }) => method + ' ' + new URL(url).href}
          />
        </div>
        {!!commands.length && (
          <div className="hostAccessRisk">
            <TriangleAlert size={15} aria-hidden="true" />
            命令以 SSH 账号运行，可修改文件、读取敏感信息和访问网络。
          </div>
        )}
        {!!requests.length && <small>插件可从主机向这些地址发送数据。</small>}
      </div>
      <footer className="row">
        <small className="spacer">授权将保留，可在插件管理中撤销</small>
        <Button size="sm" variant="ghost" onClick={close}>
          取消
        </Button>
        <Button size="sm" onClick={() => answer(true)}>
          允许
        </Button>
      </footer>
    </Modal>
  )
}
