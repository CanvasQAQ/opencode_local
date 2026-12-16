import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Icon } from './Messages'
import { urlFor } from './sync'

const json = (value) => JSON.stringify(value, null, 2)
const actions = {
  项目配置: 'PATCH /config',
  全局配置: 'PATCH /global/config',
  创建会话: 'POST /session',
  修改会话: 'PATCH /session/{sessionID}',
  发送消息: 'POST /session/{sessionID}/prompt_async',
  '执行 Shell 命令': 'POST /session/{sessionID}/shell',
  初始化会话: 'POST /session/{sessionID}/init',
  分享会话: 'POST /session/{sessionID}/share',
  取消分享: 'DELETE /session/{sessionID}/share',
  修改消息片段: 'PATCH /session/{sessionID}/message/{messageID}/part/{partID}',
  删除消息片段: 'DELETE /session/{sessionID}/message/{messageID}/part/{partID}',
  删除消息: 'DELETE /session/{sessionID}/message/{messageID}',
  新建终端: 'POST /pty',
  'MCP 状态': 'GET /mcp',
  '添加 MCP': 'POST /mcp',
  '连接 MCP': 'POST /mcp/{name}/connect',
  '断开 MCP': 'POST /mcp/{name}/disconnect',
  创建工作树: 'POST /experimental/worktree',
  重置工作树: 'POST /experimental/worktree/reset',
  删除工作树: 'DELETE /experimental/worktree',
  '初始化 Git': 'POST /project/git/init',
  应用补丁: 'POST /vcs/apply',
  服务端升级: 'POST /global/upgrade',
  其他接口: 'GET /global/health',
}
const risks = {
  分享会话: '服务端可能将会话内容发布到外部并生成公开链接。',
  服务端升级: '服务端可能联网下载并安装新版本，导致连接中断。',
  删除工作树: '将删除远端工作树及其文件。',
  重置工作树: '远端未提交的修改可能丢失。',
  应用补丁: '将修改远端工作区文件。',
}
const fields = {
  '执行 Shell 命令': { command: '命令' },
  创建工作树: { name: '工作树名称', startCommand: '启动命令' },
  删除工作树: { directory: '工作树目录' },
  重置工作树: { directory: '工作树目录' },
  应用补丁: { patch: 'Git 补丁' },
  新建终端: { title: '终端名称', cwd: '工作目录', command: '启动程序' },
  创建会话: { title: '会话标题' },
  服务端升级: { target: '目标版本' },
}
export default function ServerActions({
  seed,
  draft,
  d,
  api,
  directory,
  sessionID,
  close,
  changed,
}) {
  const [action, choose] = useState(seed.action || '项目配置')
  const [method, setMethod] = useState('GET'),
    [path, setPath] = useState('')
  const [body, setBody] = useState(''),
    [result, show] = useState(''),
    [error, fail] = useState('')
  const [busy, wait] = useState(false),
    [raw, advanced] = useState(false)
  const [partID, selectPart] = useState(seed.parts?.[0]?.id || '')
  const controller = useRef()
  const events = useRef()
  function stopStream() {
    events.current?.close()
    events.current = null
  }
  const custom = action === '其他接口'
  const config = action === '项目配置' || action === '全局配置'
  const part = seed.parts?.find((p) => p.id === partID)
  const values = { sessionID, messageID: seed.messageID, partID, name: seed.name }
  function route(template) {
    const [verb, url] = template.split(' ')
    setMethod(verb)
    setPath(
      url.replace(/\{(\w+)\}/g, (match, key) =>
        values[key] ? encodeURIComponent(values[key]) : match,
      ),
    )
  }
  useEffect(() => {
    const ac = new AbortController()
    controller.current = ac
    show('')
    fail('')
    advanced(false)
    route(actions[action])
    const model = d.models.find((m) => m.key === draft.model)
    const ref = model && { providerID: model.providerID, modelID: model.id }
    const init = {
      初始化会话: { ...ref, messageID: 'msg_' + crypto.randomUUID().replaceAll('-', '') },
      '执行 Shell 命令': { agent: draft.agent, model: ref },
      发送消息: {
        agent: draft.agent || undefined,
        model: ref,
        parts: [{ type: 'text', text: draft.text }, ...draft.files],
      },
      修改消息片段: part,
      新建终端: { cwd: directory, args: [], env: {} },
      '添加 MCP': { name: '', config: { type: 'local', command: [] } },
      删除工作树: { directory: seed.tree },
      重置工作树: { directory: seed.tree },
    }[action]
    setBody(init ? json(init) : '')
    if (config) {
      wait(true)
      api(actions[action].split(' ')[1], { signal: ac.signal })
        .then((value) => {
          if (!ac.signal.aborted) setBody(json(value))
        })
        .catch((e) => {
          if (!ac.signal.aborted) fail(e.message)
        })
        .finally(() => {
          if (!ac.signal.aborted) wait(false)
        })
    }
    if (action === 'MCP 状态') {
      wait(true)
      api('/mcp', { signal: ac.signal })
        .then((value) => {
          if (!ac.signal.aborted) show(json(value[seed.name] || value))
        })
        .catch((e) => {
          if (!ac.signal.aborted) fail(e.message)
        })
        .finally(() => {
          if (!ac.signal.aborted) wait(false)
        })
    }
    return () => {
      ac.abort()
      stopStream()
    }
  }, [action, partID])
  async function run(e) {
    e.preventDefault()
    if (busy) return
    stopStream()
    fail('')
    show('')
    const ac = controller.current
    try {
      if (!/^\/(?!\/)/.test(path) || path.includes('{') || path.includes('}'))
        throw Error('请填写完整的服务端路径和参数')
      const data = body.trim() && method !== 'GET' ? JSON.parse(body) : undefined
      const endpoint = path.split('?')[0]
      const risk =
        endpoint === '/global/upgrade'
          ? risks['服务端升级']
          : method === 'POST' && endpoint.endsWith('/share')
            ? risks['分享会话']
            : risks[action]
      if (
        method !== 'GET' &&
        !confirm(
          (risk || '将在当前服务端执行此操作。') + '\n' + method + ' ' + path + '\n确认继续？',
        )
      )
        return
      wait(true)
      if (method === 'GET' && path.split('?')[0].endsWith('/event')) {
        const stream = new EventSource(urlFor(path, directory))
        events.current = stream
        stream.onmessage = (e) => show((prev) => prev + e.data + '\n')
        stream.onerror = () => fail('事件流中断，正在等待重新连接')
        stream.onopen = () => fail('')
        return
      }
      const response = await api(path, { method, body: data, signal: ac.signal })
      if (ac.signal.aborted) return
      show(typeof response === 'string' ? response : json(response ?? '操作成功'))
      if (method !== 'GET') changed(action, response)
    } catch (e) {
      if (!ac.signal.aborted) fail(e.message)
    } finally {
      if (!ac.signal.aborted) wait(false)
    }
  }
  let form
  try {
    form = JSON.parse(body || '{}')
  } catch {}
  const simple = fields[action] && !raw && form
  return (
    <div
      className="overlay"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') close()
      }}
    >
      <section role="dialog" aria-label="服务端操作" className="quick-settings server-actions">
        <header className="row">
          <strong>服务端操作</strong>
          <span className="spacer" />
          <Icon title="关闭服务端操作" icon={X} onClick={close} />
        </header>
        <form onSubmit={run}>
          <div className="quick-body">
            <select
              aria-label="操作类型"
              disabled={busy}
              value={action}
              onChange={(e) => choose(e.target.value)}
            >
              {Object.keys(actions).map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
            {custom && (
              <select
                aria-label="接口模板"
                disabled={busy}
                value=""
                onChange={(e) => {
                  stopStream()
                  route(e.target.value)
                  show('')
                  fail('')
                  setBody('')
                }}
              >
                <option value="" disabled>
                  从 SDK 选择接口
                </option>
                {__SERVER_ROUTES__.map((key) => (
                  <option key={key}>{key}</option>
                ))}
              </select>
            )}
            {action.includes('片段') && !!seed.parts?.length && (
              <select
                aria-label="消息片段"
                disabled={busy}
                value={partID}
                onChange={(e) => selectPart(e.target.value)}
              >
                {seed.parts.map((p, i) => (
                  <option key={p.id} value={p.id}>
                    {i + 1} · {p.type} {p.tool}
                  </option>
                ))}
              </select>
            )}
            <div className="row">
              {custom ? (
                <select
                  aria-label="请求方法"
                  disabled={busy}
                  value={method}
                  onChange={(e) => {
                    stopStream()
                    setMethod(e.target.value)
                  }}
                >
                  {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              ) : (
                <small>{method}</small>
              )}
              <Input
                aria-label="服务端路径"
                disabled={busy}
                value={path}
                onChange={(e) => {
                  stopStream()
                  setPath(e.target.value)
                }}
                readOnly={!custom && !actions[action].includes('{')}
              />
            </div>
            {simple &&
              Object.entries(fields[action]).map(([k, label]) => {
                const Field = ['patch', 'command'].includes(k) ? 'textarea' : Input
                return (
                  <label key={k}>
                    {label}
                    <Field
                      rows={6}
                      value={form[k] || ''}
                      onChange={(e) => setBody(json({ ...form, [k]: e.target.value || undefined }))}
                    />
                  </label>
                )
              })}
            {fields[action] && (
              <button type="button" onClick={() => advanced(!raw)}>
                {raw ? '返回表单' : '编辑全部参数'}
              </button>
            )}
            {!simple && method !== 'GET' && (
              <textarea
                aria-label="请求参数"
                placeholder="请求参数（JSON）"
                spellCheck={false}
                rows={config ? 13 : 6}
                disabled={busy}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            )}
            {error && (
              <div role="alert" className="error">
                {error}
              </div>
            )}
            {result && <pre aria-label="服务端结果">{result}</pre>}
          </div>
          <footer className="row end">
            <Button variant="ghost" type="button" onClick={close}>
              关闭
            </Button>
            <Button type="submit" disabled={busy || (config && !body.trim())}>
              {busy ? '处理中…' : config ? '保存配置' : method === 'GET' ? '读取' : '执行'}
            </Button>
          </footer>
        </form>
      </section>
    </div>
  )
}
