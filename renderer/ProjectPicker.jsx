import { useEffect, useLayoutEffect, useState, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoaderCircle, Folder, ChevronUp, X, Plus } from 'lucide-react'
import { Icon } from './Messages'
import { clean, leaf, remote } from './api.mjs'
import { canonicalPath } from './workbench'
import { address } from './projects.mjs'
import { operationProgress, states } from './ServiceMenu'

export default function ProjectPicker({ desk, host }) {
  const dialog = useRef()
  const { phase, route, error } = host.status
  const progress = operationProgress(host)
  const problem = host.serviceError || error
  const close = () => desk.pick(null)
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="localDialog picker"
      aria-label="添加项目"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="row">
        <b>添加项目</b>
        <div className="spacer" />
        <Icon title="关闭" icon={X} onClick={close} />
      </header>
      <div className="row chooseHost">
        <label>
          主机
          <select value={host.id} onChange={(e) => desk.pick(desk.hosts.get(e.target.value))}>
            {[...desk.hosts.values()].map((h) => (
              <option key={h.id} value={h.id}>
                {address(h.profile)}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => desk.openForm(true)}>
          <Plus size={15} />
          添加主机
        </button>
      </div>
      {route ? (
        <Browse
          key={route}
          route={route}
          requestSignal={desk.requestSignal}
          showLog={() => desk.showLog(host.id)}
          initialDirectory={desk.pickerPaths.get(host.id) ?? host.ctx.directory}
          remember={(path) => desk.pickerPaths.set(host.id, path)}
          close={close}
          add={(path) => {
            if (desk.picker !== host.id || host.status.route !== route) return
            const draft = desk.pickerDraft
            close()
            host.add(path, draft)
          }}
        />
      ) : (
        <div className="pickerState" role={!progress && problem ? 'alert' : 'status'}>
          {!progress && ['idle', 'offline', 'stopped'].includes(phase) ? (
            <>
              <span>{problem || states[phase]}</span>
              {problem && (
                <button className="logLink" onClick={() => desk.showLog(host.id)}>
                  查看日志
                </button>
              )}
              {phase === 'stopped' ? (
                <Button onClick={() => desk.control(host, 'start')}>启动服务</Button>
              ) : (
                <Button onClick={() => desk.ensure(host)}>{problem ? '重试' : '连接'}</Button>
              )}
            </>
          ) : (
            <>
              <LoaderCircle className="spin" size={16} />
              {progress || states[phase]}
              <button className="logLink" onClick={() => desk.showLog(host.id)}>
                查看日志
              </button>
              {!progress && host.attached && (
                <Button variant="neutral" onClick={host.disconnect}>
                  取消连接
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </dialog>
  )
}

function Browse({ route, add, close, initialDirectory, remember, showLog, requestSignal }) {
  const [path, setPath] = useState(initialDirectory || ''),
    [folders, setFolders] = useState([]),
    [projects, setProjects] = useState([]),
    [error, setError] = useState(null),
    [loading, setLoading] = useState(false)
  const rev = useRef(0)
  const pending = useRef()
  async function browse(value, open = false) {
    const key = ++rev.current
    pending.current?.abort()
    pending.current = new AbortController()
    const { signal } = pending.current
    const dir = clean(value)
    if (!value.startsWith('/')) {
      setLoading(false)
      return setError({ message: '请输入 Linux 绝对路径' })
    }
    setLoading(true)
    setError(null)
    setFolders([])
    try {
      const api = remote(dir, route)
      const info = await api('/path', { signal: requestSignal(signal) })
      if (rev.current !== key) return
      const data = canonicalPath(info)
      const files = await remote(data, route)('/file?path=.', { signal: requestSignal(signal) })
      if (rev.current !== key) return
      if (!info.directory || !Array.isArray(files)) throw Error('远端目录不可用')
      if (open) {
        add(data)
        return
      }
      setPath(data)
      remember(data)
      setFolders(
        files
          .filter((f) => f.type === 'directory')
          .map((f) => (data === '/' ? '' : data) + '/' + f.name),
      )
    } catch (e) {
      if (rev.current === key) setError({ message: e.message, remote: true })
    } finally {
      if (rev.current === key) setLoading(false)
    }
  }
  useEffect(() => {
    const initial = new AbortController()
    const api = remote('', route)
    api('/project', { signal: requestSignal(initial.signal) })
      .then((rows) => setProjects([...new Set(rows.map((x) => x.worktree).filter(Boolean))]))
      .catch(() => {})
    api('/path', { signal: requestSignal(initial.signal) })
      .then((info) => {
        if (!rev.current) browse(initialDirectory || info.home || info.directory)
      })
      .catch((e) => {
        if (!rev.current) setError({ message: e.message, remote: true })
      })
    return () => {
      rev.current++
      initial.abort()
      pending.current?.abort()
    }
  }, [route])
  return (
    <>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          browse(path)
        }}
      >
        <Icon
          title="上级目录"
          disabled={path === '/'}
          icon={ChevronUp}
          onClick={() => browse(path.slice(0, path.lastIndexOf('/')) || '/')}
        />
        <Input
          autoFocus
          aria-label="项目路径"
          value={path}
          placeholder="/home/user/project"
          onChange={(e) => {
            rev.current++
            setLoading(false)
            setPath(e.target.value)
            remember(e.target.value)
            setFolders([])
          }}
        />
        <Button type="submit" variant="neutral" size="sm">
          浏览
        </Button>
      </form>
      <div className="pickerList">
        {error && (
          <p className="error">
            <span>{error.message}</span>
            {error.remote && (
              <button className="logLink" onClick={showLog}>
                查看日志
              </button>
            )}
          </p>
        )}
        {loading ? (
          <LoaderCircle className="spin" size={16} />
        ) : (
          folders.map((f) => (
            <button key={f} onClick={() => browse(f)}>
              <Folder size={15} />
              {leaf(f)}
            </button>
          ))
        )}
        {!!projects.length && <small>已知工作区</small>}
        {projects.map((p) => (
          <button key={p} onClick={() => browse(p)}>
            <Folder size={15} />
            {p}
          </button>
        ))}
      </div>
      <div className="row end">
        <Button variant="ghost" onClick={close}>
          取消
        </Button>
        <Button disabled={loading || !path} onClick={() => browse(path, true)}>
          打开此目录
        </Button>
      </div>
    </>
  )
}
