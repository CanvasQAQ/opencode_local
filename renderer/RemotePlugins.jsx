import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Trash2, X } from 'lucide-react'
import Select from './Select'

const validLimit = (value) => /^[1-9]\d{0,3}$/.test(value)

function ModelLimits({ title, unit, models, limits, edit, disabled }) {
  const options = models
    .filter((m) => !Object.hasOwn(limits, m.key))
    .map((m) => ({
      value: m.key,
      label: m.name && m.name !== m.id ? m.name + ' · ' + m.key : m.key,
    }))
  return (
    <div className="pluginLimits">
      <div className="row">
        <b>{title}</b>
        <small>未设置的模型不限</small>
      </div>
      {Object.entries(limits).map(([key, count]) => (
        <div key={key} className="row">
          <span className="pluginModel" title={key}>
            {key}
          </span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={9999}
            step={1}
            placeholder="上限"
            aria-label={key + ' ' + unit}
            aria-invalid={count !== '' && !validLimit(count)}
            disabled={disabled}
            autoFocus={count === ''}
            value={count}
            onChange={(e) => edit({ ...limits, [key]: e.target.value })}
          />
          <button
            type="button"
            className="icon"
            aria-label={'移除 ' + key}
            title="移除模型限制"
            disabled={disabled}
            onClick={() => {
              const next = { ...limits }
              delete next[key]
              edit(next)
            }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      ))}
      {Object.values(limits).some((n) => n !== '' && !validLimit(n)) && (
        <div role="alert" className="pluginError">
          请输入 1 至 9999 的整数
        </div>
      )}
      <Select
        label="模型"
        placeholder={
          !models.length ? '暂无可用模型' : options.length ? '添加模型' : '已添加所有模型'
        }
        searchable
        value=""
        options={options}
        disabled={disabled}
        onChange={(key) => edit({ ...limits, [key]: '' })}
      />
    </div>
  )
}

function statusText(status) {
  if (!status) return '未检测'
  if (status.conflict) return '文件冲突'
  if (!status.hash) return status.loaded ? '文件已移除，仍在运行' : '未安装'
  return [status.loaded ? '已加载' : '未确认加载', status.version].filter(Boolean).join(' · ')
}

function ServerPlugin({ plugin, project, busy, drafts, draftKey, setRemoteBusy }) {
  const [status, update] = useState(null)
  const [pending, wait] = useState('')
  const [error, report] = useState('')
  const [draft, setDraft] = useState(() => drafts.get(draftKey))
  const [field] = plugin.server.settings
  const saved = status?.settings?.[field?.key] ?? {}
  const limits = draft?.limits ?? saved
  const canWrite = status?.writable && !status.conflict
  const disabled = busy || !!pending
  const installed = !!status?.hash
  const canUpdate = !plugin.remoteOnly && installed && !status.current
  const submit = !installed ? '安装到服务端' : canUpdate ? '更新至 ' + plugin.version : '保存设置'

  // Keep edits across tab changes, reconnects and canceled native confirmations.
  function edit(next) {
    if (
      next &&
      (Object.keys(next).length !== Object.keys(saved).length ||
        Object.entries(next).some(([key, count]) => String(saved[key]) !== String(count)))
    ) {
      const value = { limits: next, base: draft ? draft.base : status.hash }
      drafts.set(draftKey, value)
      setDraft(value)
    } else {
      drafts.delete(draftKey)
      setDraft(null)
    }
  }

  async function run(operation) {
    if (disabled) return
    report('')
    setRemoteBusy(true)
    wait(operation)
    try {
      const request = {
        action: 'remote',
        operation,
        id: project.profileID,
        route: project.route,
        directory: project.directory,
        digest: plugin.digest,
      }
      if (operation !== 'check') request.expected = status.hash
      if (operation === 'install') {
        request.settings = field
          ? {
              [field.key]: Object.fromEntries(
                Object.entries(limits).map(([key, n]) => [key, Number(n)]),
              ),
            }
          : {}
      }
      const result = await window.desktop.plugin(request)
      if (result?.canceled) return
      if (result?.error) throw Error(result.error)
      update(result)
      if (operation === 'install' || operation === 'remove') {
        if (drafts.get(draftKey) === draft) edit(null)
      }
      if (operation !== 'check') project.reloadConfig?.()
    } catch (e) {
      report(e.message || '无法访问服务端插件，请重新检测')
    } finally {
      wait('')
      setRemoteBusy(false)
    }
  }

  return (
    <section role="group" aria-label={plugin.name} className="pluginItem serverPlugin">
      <div className="row">
        <b>{plugin.name}</b>
        <small role="status">{statusText(status)}</small>
        <div className="spacer" />
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => run('check')}>
          {pending === 'check' ? '检测中…' : status ? '重新检测' : '检测'}
        </Button>
      </div>
      {status?.warning && <p role="status">{status.warning}</p>}
      {plugin.remoteOnly && <p>本地插件包已移除，重新导入后可修改设置。</p>}
      {status?.conflict && !status.warning && (
        <p role="alert">同名文件不属于此插件，请先在服务端核对。</p>
      )}
      {status && !status.writable && !status.conflict && !status.warning && (
        <p role="status">当前项目无法写入服务端插件。</p>
      )}
      {draft && !status && <p>有未保存的设置，检测后可继续编辑。</p>}
      {draft && status && draft.base !== status.hash && (
        <p role="status">服务端配置已变化，当前显示的是未保存的编辑。</p>
      )}
      {status && !status.conflict && field && !plugin.remoteOnly && (
        <ModelLimits
          title={field.title}
          unit={plugin.server.imageLimitKey === field.key ? '图片上限' : '上限'}
          models={project.models}
          disabled={disabled || !canWrite}
          {...{ limits, edit }}
        />
      )}
      {error && (
        <div className="pluginError" role="alert">
          {error}
        </div>
      )}
      {status && !status.conflict && (
        <div className="row serverActions">
          {installed && (
            <button
              type="button"
              className="icon"
              aria-label="从服务端卸载"
              title="从服务端卸载"
              disabled={disabled || !canWrite}
              onClick={() => run('remove')}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          )}
          {(installed || status.loaded || status.warning) && (
            <Button size="sm" variant="ghost" disabled={disabled} onClick={() => run('reload')}>
              {pending === 'reload' ? '重新加载中…' : '重新加载'}
            </Button>
          )}
          <div className="spacer" />
          {draft && (
            <Button size="sm" variant="ghost" disabled={disabled} onClick={() => edit(null)}>
              还原设置
            </Button>
          )}
          {!plugin.remoteOnly && (!installed || canUpdate || field) && (
            <Button
              size="sm"
              disabled={
                disabled ||
                !canWrite ||
                !Object.values(limits).every(validLimit) ||
                (installed && !canUpdate && !draft)
              }
              onClick={() => run('install')}
            >
              {pending === 'install' ? '保存中…' : submit}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

export default function RemotePlugins({ packages, project, busy, serverDrafts, setRemoteBusy }) {
  if (!project) return <div className="pluginEmpty">请先连接服务并打开项目</div>
  if (!packages.length) {
    return (
      <div className="pluginEmpty">
        <span>暂无服务端插件</span>
        <small>从文件安装包含服务端组件的插件包</small>
      </div>
    )
  }
  return (
    <>
      <div className="pluginProject" title={project.directory}>
        {project.directory}
      </div>
      {packages.map((plugin) => {
        const key = JSON.stringify([project.profileID, project.directory, plugin.digest])
        return (
          <ServerPlugin
            key={key}
            draftKey={key}
            drafts={serverDrafts}
            {...{ plugin, project, busy, setRemoteBusy }}
          />
        )
      })}
    </>
  )
}
