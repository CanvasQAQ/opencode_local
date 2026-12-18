import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SessionList, SessionContext } from './SessionList'
import { promptSettings, referenceHint } from './sessions.mjs'
import ServerActions from './ServerActions'
import ServiceMenu, { serviceProgress } from './ServiceMenu'
import { Notice } from './Feedback'
import { useCallback, useEffect, useState, useRef } from 'react'
import {
  CircleCheck,
  Copy,
  FolderPlus,
  Folder,
  ChevronUp,
  Play,
  Power,
  Archive,
  ArchiveRestore,
  Search,
  Trash2,
  Pencil,
  Ellipsis,
  X,
  PanelLeft,
  FolderTree,
  FileDiff,
  SquareTerminal,
  Wrench,
  Sun,
  Moon,
  Monitor,
  GitFork,
  RotateCw,
  LoaderCircle,
  SquarePen,
  Server,
  ArrowLeft,
  Settings2,
  ListChecks,
} from 'lucide-react'
import { clean, defaultsFor, leaf, post, remote, useDirectory } from './sync'
import { Approval, Icon, Transcript } from './Messages'
import Composer, { draftOf } from './Composer'
import Inspector from './Inspector'
import { PluginButton } from './Plugins'
import { useProjectPlugins } from './PluginProject'
import { keyOf } from './permission-lock.cjs'
import { sessionReminders } from './session-reminders.mjs'
import { exceedsImageLimit } from './image-limits.mjs'
import { useConsultation } from './useConsultation'

function canonicalPath(info) {
  const value = info?.directory
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    /[\x00-\x1f\x7f]/.test(value) ||
    value.split('/').some((part) => part === '.' || part === '..')
  )
    throw Error('服务端未返回有效的项目路径')
  return clean(value)
}

function hasUnsentWork(draft) {
  return (
    draft.text ||
    draft.queue.length ||
    draft.files.length ||
    (draft.consultation && draft.consultation.phase !== 'done')
  )
}

function ProjectPicker({ add, close, initialDirectory }) {
  const [path, setPath] = useState(initialDirectory || ''),
    [folders, setFolders] = useState([]),
    [projects, setProjects] = useState([]),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false)
  const rev = useRef(0)
  async function browse(value, open = false, updatePath = true) {
    const key = ++rev.current
    const dir = clean(value)
    if (!value.startsWith('/')) return setError('请输入 Linux 绝对路径')
    setLoading(true)
    setError('')
    setFolders([])
    try {
      const api = remote(dir)
      const info = await api('/path')
      const data = canonicalPath(info)
      const files = await remote(data)('/file?path=.')
      if (rev.current !== key) return
      if (!info.directory || !Array.isArray(files)) throw Error('远端目录不可用')
      if (open) {
        add(data)
        return
      }
      if (updatePath) setPath(data)
      setFolders(
        files
          .filter((f) => f.type === 'directory')
          .map((f) => (data === '/' ? '' : data) + '/' + f.name),
      )
    } catch (e) {
      if (rev.current === key) setError(e.message)
    } finally {
      if (rev.current === key) setLoading(false)
    }
  }
  useEffect(() => {
    remote()('/project')
      .then((rows) => setProjects([...new Set(rows.map((x) => x.worktree).filter(Boolean))]))
      .catch(() => {})
    remote()('/path')
      .then((info) => {
        if (!rev.current) browse(initialDirectory || info.home || info.directory, false, false)
      })
      .catch(() => {})
  }, [])
  return (
    <div className="overlay" onKeyDown={(e) => e.key === 'Escape' && close()}>
      <section role="dialog" aria-label="添加项目" className="picker">
        <header className="row">
          <h3>添加项目</h3>
          <div className="spacer" />
          <Icon title="关闭" icon={X} onClick={close} />
        </header>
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
              setFolders([])
            }}
          />
          <Button type="submit" variant="neutral" size="sm">
            浏览
          </Button>
        </form>
        <div className="pickerList">
          {error && <p className="error">{error}</p>}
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
      </section>
    </div>
  )
}
export default function Workspace({
  status,
  profile,
  theme,
  onTheme,
  onDisconnect,
  onConnect,
  onService,
}) {
  const [ctx, setCtx] = useState(profile.workspace)
  const [picker, showPicker] = useState(false)
  const approvalAttempts = useRef(new Map())
  const [verifiedDirectory, verifyDirectory] = useState('')
  const [collapsed, collapse] = useState(false)
  const [error, report] = useState('')
  const [serviceState, setServiceState] = useState({})
  const { busy: serviceBusy, error: serviceError, reloaded } = serviceState
  const [reloadVersion, reloadProject] = useState(0)
  const drafts = useRef(Object.create(null))
  const { projects, directory, sessionID } = ctx
  const online = status.phase === 'online'
  const stopped = status.phase === 'stopped'
  const progress = serviceProgress[status.phase]
  const projectOpen = !!directory && verifiedDirectory === directory
  const sidebarHidden = collapsed && projectOpen
  const retryable = status.phase === 'offline' || (status.phase === 'idle' && status.error)
  useEffect(() => {
    // Requests made against the previous gateway may have failed during a restart.
    if (online) report('')
  }, [online])
  useEffect(() => {
    if (!reloaded) return
    if (!online || error || reloaded !== directory) {
      setServiceState({})
      return
    }
    const timer = setTimeout(() => setServiceState({}), 2400)
    return () => clearTimeout(timer)
  }, [reloaded, online, error, directory])
  async function service(action) {
    if (serviceBusy || progress) return
    setServiceState({ busy: true })
    report('')
    try {
      const result =
        action === 'reload' ? await onService(action, directory) : await onService(action)
      if (result?.reloaded === true) {
        reloadProject((n) => n + 1)
        setServiceState({ reloaded: directory })
      } else setServiceState({ error: result?.error })
    } catch {
      setServiceState({ error: '服务操作失败，请重试' })
    }
  }
  function patch(v) {
    setCtx((current) => ({ ...current, ...v }))
  }
  useEffect(() => {
    window.desktop.workspace({ ...ctx, id: profile.id }).then((r) => r?.error && report(r.error))
  }, [ctx])
  const selection = useRef(0)
  async function select(path) {
    const request = ++selection.current
    try {
      const resolved = canonicalPath(await remote(path)('/path'))
      if (request !== selection.current) return
      verifyDirectory(resolved)
      setCtx((current) => ({
        ...current,
        directory: resolved,
        projects: [
          ...new Set([...current.projects.map((p) => (p === path ? resolved : p)), resolved]),
        ],
        sessionID: '',
      }))
      showPicker(false)
      report('')
    } catch (error) {
      if (request === selection.current) report(error.message)
    }
  }
  useEffect(() => {
    if (!online || !directory) return
    let active = true
    remote(directory)('/path')
      .then((info) => {
        if (!active) return
        const resolved = canonicalPath(info)
        verifyDirectory(resolved)
        if (resolved === directory) return
        for (const key of Object.keys(drafts.current)) {
          if (!key.startsWith(directory + '\0')) continue
          const replacement = resolved + key.slice(directory.length)
          if (!drafts.current[replacement]) drafts.current[replacement] = drafts.current[key]
        }
        setCtx((current) =>
          current.directory !== directory
            ? current
            : {
                ...current,
                directory: resolved,
                projects: [
                  ...new Set(current.projects.map((p) => (p === directory ? resolved : p))),
                ],
              },
        )
      })
      .catch((error) => active && report(error.message))
    return () => {
      active = false
    }
  }, [online, directory])
  function remove(path) {
    if (!confirm('从列表移除 ' + path + '？远程文件和会话将保留。')) return
    const remaining = projects.filter((x) => x !== path)
    patch({
      projects: remaining,
      ...(directory === path ? { directory: remaining[0] || '', sessionID: '' } : {}),
    })
  }
  useEffect(() => {
    function beforeClose(event) {
      if (Object.values(drafts.current).some(hasUnsentWork)) event.preventDefault()
    }
    addEventListener('beforeunload', beforeClose)
    return () => removeEventListener('beforeunload', beforeClose)
  }, [])
  const disconnect = async () => {
    const items = Object.values(drafts.current)
    if (
      items.some(hasUnsentWork) &&
      !confirm('断开连接将丢弃草稿、队列和未发送的询问结果，继续吗？')
    )
      return
    // Allow cancellation and verified cleanup to use this connection.
    const active = items.map((item) => item.consultation).filter((run) => run?.controller)
    for (const run of active) run.controller.abort()
    if (active.length)
      await Promise.race([
        Promise.allSettled(active.map((run) => run.turn)),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ])
    onDisconnect()
  }
  const side = (list) => (
    <aside className="sidebar">
      <div className="host row">
        <ServiceMenu
          profile={profile}
          status={status}
          onAction={service}
          disabled={serviceBusy}
          canReload={projectOpen}
        />
        <div className="spacer" />
        <Icon title="断开连接" icon={Power} onClick={disconnect} />
      </div>
      <div className="row sectionTitle">
        <small>项目</small>
        <div className="spacer" />
        <Icon
          icon={FolderPlus}
          title="添加项目"
          disabled={!online}
          onClick={() => showPicker(true)}
        />
      </div>
      <div className="projects">
        {projects.map((path) => (
          <div key={path} className={'row item ' + (path === directory ? 'selected' : '')}>
            <button
              title={path}
              disabled={!online}
              onClick={() => path !== directory && select(path)}
            >
              <Folder size={15} />
              <span>
                {projects.filter((p) => leaf(p) === leaf(path)).length > 1 ? path : leaf(path)}
              </span>
            </button>
            <Icon title="移除项目" icon={X} onClick={() => remove(path)} />
          </div>
        ))}
      </div>
      {list}
      <div className="row foot">
        <small>OpenCode Local</small>
        <div className="spacer" />
        <PluginButton />
        <Icon
          title={'外观 · ' + { system: '跟随系统', light: '浅色', dark: '深色' }[theme]}
          icon={{ system: Monitor, light: Sun, dark: Moon }[theme]}
          onClick={() => onTheme({ system: 'light', light: 'dark', dark: 'system' }[theme])}
        />
      </div>
    </aside>
  )
  return (
    <div className="workspace" data-online={online}>
      {projectOpen ? (
        <Project
          key={directory}
          serverPort={Number(profile.port)}
          {...{
            directory,
            sessionID,
            online,
            reloadVersion,
            side,
            report,
            collapsed,
            collapse,
          }}
          drafts={drafts.current}
          profileID={profile.id}
          attempts={approvalAttempts.current}
          inspectorWidth={ctx.inspectorWidth}
          resizeInspector={(inspectorWidth) => patch({ inspectorWidth })}
          navigate={(id) => patch({ sessionID: id })}
        />
      ) : (
        <>
          {side(null)}
          <div className="first">
            {directory && online ? (
              <LoaderCircle className="spin" size={32} />
            ) : (
              <FolderPlus size={38} strokeWidth={1.2} />
            )}
            <h2>{directory && online ? '正在打开项目' : '打开远程项目'}</h2>
            <Button disabled={!online} onClick={() => showPicker(true)}>
              添加项目
            </Button>
          </div>
        </>
      )}
      {picker && (
        <ProjectPicker initialDirectory={directory} close={() => showPicker(false)} add={select} />
      )}
      {!online && (
        <Notice
          className="row serviceNotice"
          role={serviceError || status.error ? 'alert' : 'status'}
        >
          {progress && <LoaderCircle className="spin" size={15} />}
          <span>
            {progress ||
              serviceError ||
              status.error ||
              (stopped ? '服务已停止' : '连接中断，正在重新连接…')}
          </span>
          {stopped && (
            <Button size="sm" disabled={serviceBusy} onClick={() => service('start')}>
              <Play size={14} />
              启动服务
            </Button>
          )}
          {sidebarHidden && !stopped && !progress && (
            <ServiceMenu
              compact
              profile={profile}
              status={status}
              onAction={service}
              disabled={serviceBusy}
            />
          )}
          {retryable && (
            <Button
              size="sm"
              disabled={serviceBusy}
              onClick={() => {
                setServiceState({})
                onConnect(profile)
              }}
            >
              重试
            </Button>
          )}
          {sidebarHidden && <Icon title="断开连接" icon={Power} onClick={disconnect} />}
        </Notice>
      )}
      {online && (serviceError || error) && (
        <Notice className="row error" role="alert">
          {serviceError || String(error)}
          <Icon
            icon={X}
            title="关闭提示"
            onClick={() => {
              setServiceState({})
              report('')
            }}
          />
        </Notice>
      )}
      {online && !error && reloaded && reloaded === directory && (
        <Notice className="row copied" role="status">
          <CircleCheck size={15} />
          项目已重新加载
        </Notice>
      )}
    </div>
  )
}
function Project({
  serverPort,
  directory,
  sessionID: id,
  navigate,
  inspectorWidth,
  resizeInspector,
  online,
  reloadVersion,
  drafts,
  side,
  report,
  collapsed,
  collapse,
  profileID,
  attempts,
}) {
  const prefix = directory + '\0'
  const pauseQueues = useCallback(
    (sessionID) => {
      const affected = sessionID ? [drafts[prefix + sessionID]] : Object.values(drafts)
      for (const item of affected) if (item?.queue.length) item.paused = true
    },
    [prefix, drafts],
  )
  const { api, d, refresh, reconcile, update, reloadConfig } = useDirectory(
    directory,
    id,
    online,
    report,
    pauseQueues,
    reloadVersion,
    profileID,
  )
  useEffect(() => {
    if (!online || !d.ready || !d.live) return
    const pending = new Set(
      Object.values(d.permission)
        .flat()
        .map((item) => keyOf(directory, item)),
    )
    for (const [key, state] of attempts) {
      if ((state.done || state.failed) && key.startsWith(directory + '\0') && !pending.has(key))
        attempts.delete(key)
    }
  })
  const pluginRef = useRef(null)
  const [context, setContext] = useState(null)
  const [copied, setCopied] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(''), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  function showContext(e, session) {
    if (!session) return
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    menu(false)
    setContext({ session, x: e.clientX || rect.left + 10, y: e.clientY || rect.bottom })
  }
  async function copyID(value) {
    menu(false)
    try {
      await navigator.clipboard.writeText(value)
      setCopied(value)
    } catch {
      report('无法写入剪贴板，请手动复制会话 ID：' + value)
    }
  }
  const [operation, manage] = useState(null)
  const [linkedFile, link] = useState(null)
  const [panelVersion, bumpPanel] = useState(0)
  function changed(action, response) {
    if (!alive.current) return
    if (action === '创建会话' && response?.id) {
      if (!d.session.some((s) => s.id === response.id)) d.session.push(response)
      go(response.id)
      manage(null)
    }
    if (action === '新建终端') {
      setTab('terminal')
      manage(null)
    }
    bumpPanel((n) => n + 1)
    reloadConfig()
    reconcile()
  }
  const [tab, setTab] = useState(''),
    [query, filter] = useState(''),
    [archive, archived] = useState(false),
    [options, menu] = useState(false)
  const openFile = useCallback((file) => {
    link(file)
    setTab('files')
  }, [])
  const [renaming, rename] = useState(false),
    [showTasks, tasks] = useState(false)
  const composer = useRef({}),
    search = useRef(),
    alive = useRef(true)
  const sid = useRef(id)
  sid.current = id
  const draft = draftOf(drafts, prefix + id)
  const { sending, stopping } = draft
  const canSubmit = online && d.ready && d.configReady
  const current = d.session.find((s) => s.id === id)
  const consultation = useConsultation({
    api,
    d,
    draft,
    id,
    directory,
    profileID,
    online: canSubmit,
    reloadVersion,
    submit,
    report,
    update,
  })
  const plugins = useProjectPlugins({
    d,
    reloadConfig,
    current,
    id,
    api,
    online,
    directory,
    profileID,
    attempts,
    reconcile,
    update,
    report,
    pluginRef,
    draft,
    composer,
    setTab,
    tab,
    collapse,
  })
  const status = d.session_status[id]?.type
  const busy =
    online &&
    !!id &&
    (stopping || d.awaitingStatus.has(id) || status === 'busy' || status === 'retry')
  const todos = d.todo[id] || []
  const requests = [...(d.permission[id] || []), ...(d.question[id] || [])]
  const childRequest =
    id &&
    d.session.find(
      (s) => s.parentID === id && (d.permission[s.id]?.length || d.question[s.id]?.length),
    )
  function go(sessionID = '') {
    menu(false)
    rename(false)
    report('')
    navigate(sessionID)
    archived(false)
    filter('')
  }
  useEffect(() => {
    if (!online) return
    const reminders = sessionReminders(d, {
      desktop: window.desktop,
      host: { d, directory, api, attempts, reconcile, update, report },
      current: () => sid.current,
      draft: (key) => drafts[prefix + key],
      approval: (item) => attempts.get(keyOf(directory, item)),
      open: (key) => {
        if (sid.current !== key) go(key)
        else {
          const card = document.querySelector('.approval-content')
          if (card) card.focus()
          else
            document
              .querySelector('.transcript article:last-child')
              ?.scrollIntoView({ block: 'end' })
        }
      },
    })
    d.reminders = reminders
    return () => {
      delete d.reminders
      reminders.dispose()
    }
  }, [d, online, directory, drafts, attempts, api, reconcile, update, report])
  useEffect(() => {
    const seen = () => d.reminders?.seen(id)
    if (document.hasFocus()) seen()
    window.addEventListener('focus', seen)
    return () => window.removeEventListener('focus', seen)
  }, [d, id])
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )
  useEffect(() => {
    if (!online) {
      pauseQueues()
      update()
    }
  }, [online, pauseQueues, update])
  useEffect(() => {
    if (d.ready && id && !current && !sending) go('')
  }, [id, current, d.ready, sending])
  useEffect(() => {
    function hot(e) {
      if (e.key === 'Escape') {
        menu(false)
        rename(false)
      }
      if (!e.metaKey && !e.ctrlKey) return
      const key = e.key.toLowerCase()
      if (key === 'n') {
        e.preventDefault()
        go()
        composer.current.focus?.()
      }
      if (key === 'k') {
        e.preventDefault()
        collapse(false)
        requestAnimationFrame(() => search.current?.focus())
      }
      if (key === 'b') {
        e.preventDefault()
        collapse(!collapsed)
      }
    }
    addEventListener('keydown', hot)
    return () => removeEventListener('keydown', hot)
  })
  async function action(name, value) {
    menu(false)
    if (!id || !online || !alive.current) return
    if (name === 'abort' && draft.stopping) return
    const url = '/session/' + id
    try {
      if (name === 'delete') {
        if (!confirm('永久删除该会话及其关联记录？')) return
        await api(url, { method: 'DELETE' })
        go()
      } else if (name === 'archive' || name === 'rename') {
        await api(url, {
          method: 'PATCH',
          body:
            name === 'rename'
              ? { title: value }
              : { time: { archived: current.time?.archived ? 0 : Date.now() } },
        })
        if (name === 'archive') go()
        rename(false)
      } else if (name === 'fork') {
        const result = await post(api, url + '/fork', { messageID: value })
        await refresh()
        if (alive.current) go(result.id)
        return
      } else if (name === 'summarize') {
        const last = d.message[id]?.findLast((m) => m.role === 'user' && m.model)?.model
        const model = d.models.find(
          (m) =>
            m.key ===
            (draft.model ||
              defaultsFor(d, id, draft.agent).model ||
              last?.providerID + '/' + last?.modelID),
        )
        if (!model) throw Error('请先在输入栏选择压缩使用的模型')
        if (!confirm('压缩当前会话上下文？')) return
        await post(api, url + '/summarize', {
          modelID: model.id,
          providerID: model.providerID,
          auto: false,
        })
      } else if (name === 'abort') {
        consultation.stop()
        draft.stopping = true
        d.reminders?.stop(id)
        draft.paused = draft.queue.length > 0
        update()
        await post(api, url + '/abort')
        d.awaitingStatus.delete(id)
      } else if (['revert', 'unrevert'].includes(name)) {
        if (
          !confirm(
            (name === 'revert' ? '撤销此消息及后续更改' : '恢复已撤销的更改') +
              '？将影响远端工作区文件，请先检查未保存的修改。',
          )
        )
          return
        await post(api, url + '/' + name, value ? { messageID: value } : {})
      }
      if (alive.current) await reconcile()
    } catch (e) {
      if (alive.current) report(e.message)
    } finally {
      if (name === 'abort') {
        draft.stopping = false
        update()
      }
    }
  }
  async function submit({ enqueue, queued, custom, receipt } = {}) {
    if (!online || draft.sending || draft.stopping || !alive.current) return
    if (!canSubmit) return report('正在恢复会话和服务设置，草稿已保留')
    if (receipt && (!id || sid.current !== id || !d.live)) return
    const job = queued ||
      custom || {
        text: receipt ? '' : draft.text.trim(),
        files: receipt ? [] : draft.files,
        agent: draft.agent,
        model: draft.model,
        variant: draft.variant,
      }
    if (!receipt && !job.text && !job.files.length) return
    const cmd = job.text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/)
    const limit = exceedsImageLimit(d, job, cmd?.[1], () => defaultsFor(d, id, job.agent).model)
    if (limit) {
      if (queued) {
        draft.paused = true
        update()
      }
      return report('当前模型每次最多发送 ' + limit + ' 张图片，请减少图片或分批发送。')
    }
    if (enqueue && (busy || draft.queue.length)) {
      draft.queue.push(job)
      draft.text = ''
      draft.files = []
      update()
      return
    }
    if (queued) draft.queue.shift()
    draft.sending = true
    update()
    report('')
    let target = id
    let accepted = false
    function accept() {
      if (accepted) return
      accepted = true
      draft.sending = false
      if (
        !receipt &&
        !queued &&
        !custom &&
        draft.text.trim() === job.text &&
        draft.files === job.files
      ) {
        draft.text = ''
        draft.files = []
      }
    }
    // /command can keep its HTTP request open for the entire run.
    const started = () => {
      if (cmd) accept()
    }
    try {
      if (!target) {
        const created = await post(api, '/session', {})
        if (!alive.current) return
        target = created.id
        if (!d.session.some((s) => s.id === target)) {
          d.session.push(created)
          d.session.sort((a, b) => (a.id < b.id ? -1 : 1))
        }
        drafts[prefix + target] = draft
        delete drafts[prefix]
        if (!sid.current) go(target)
      }
      const body = promptSettings(d.models, job)
      if (cmd && job.model) body.model = job.model
      if (receipt) body.parts = receipt
      else if (cmd)
        Object.assign(body, {
          command: cmd[1],
          arguments: cmd[2] || '',
          parts: job.files,
        })
      else {
        body.parts = [...(job.text ? [{ type: 'text', text: job.text }] : []), ...job.files]
        const hint = referenceHint(job.text, d.session, target, serverPort)
        if (hint) body.parts.push(hint)
      }
      // Busy sessions accept follow-ups on the same endpoint, without an abort.
      // Hold local queue delivery until the next status event or a fresh status read.
      d.awaitingStatus.set(target, started)
      update()
      await api('/session/' + target + (cmd ? '/command' : '/prompt_async'), {
        method: 'POST',
        body,
        signal: receipt ? AbortSignal.timeout(20000) : undefined,
      })
      accept()
      if (d.awaitingStatus.get(target) === started) {
        setTimeout(async () => {
          if (!alive.current || d.awaitingStatus.get(target) !== started) return
          const previous = d.session_status
          await reconcile()
          if (d.awaitingStatus.get(target) !== started) return
          if (d.session_status === previous) pauseQueues(target)
          d.awaitingStatus.delete(target)
          update()
        }, 650)
      }
      return true
    } catch (e) {
      if (queued && !accepted) draft.queue.unshift(queued)
      draft.paused = draft.queue.length > 0
      if (d.awaitingStatus.get(target) === started) d.awaitingStatus.delete(target)
      if (alive.current && sid.current === target)
        report(e.message + '。请先核对会话记录，再决定是否重试。')
    } finally {
      if (!accepted) draft.sending = false
      update()
    }
  }
  useEffect(() => {
    const next = draft.queue[0]
    if (!next || draft.paused) return
    if (!online || !d.live || status === 'retry') {
      draft.paused = true
      update()
      return
    }
    if (!id || !canSubmit || sending || busy || status !== 'idle') return
    const timer = setTimeout(() => {
      if (
        sid.current === id &&
        d.live &&
        d.session_status[id]?.type === 'idle' &&
        !d.awaitingStatus.has(id) &&
        !draft.paused &&
        draft.queue[0] === next
      )
        submit({ queued: next })
    }, 300)
    return () => clearTimeout(timer)
  }, [id, canSubmit, d.live, sending, busy, draft.queue[0], draft.paused, status])
  function edit(text, parts, retry) {
    const files = parts
      .filter((p) => p.type === 'file')
      .map(({ url, mime, filename }) => ({
        type: 'file',
        url,
        mime,
        filename,
      }))
    if (retry)
      return submit({
        custom: { text, files, agent: draft.agent, model: draft.model, variant: draft.variant },
      })
    if ((draft.text || draft.files.length) && !confirm('替换当前草稿？')) return
    Object.assign(draft, { text, files })
    update()
    composer.current.focus()
  }
  const list = (
    <>
      <div className="sectionTitle row">
        <small>{archive ? '已归档' : '会话'}</small>
        <div className="spacer" />
        <Icon
          icon={Archive}
          title="已归档"
          disabled={!online}
          active={archive}
          onClick={() => {
            archived(!archive)
            if (!archive) {
              d.includeArchives = true
              refresh().catch((e) => report(e.message))
            }
          }}
        />
        <Icon
          icon={SquarePen}
          title="新建会话"
          onClick={() => {
            go()
            composer.current.focus?.()
          }}
        />
      </div>
      <div className="search row">
        <Search size={14} />
        <input
          ref={search}
          aria-label="搜索会话"
          placeholder="搜索会话或 ID"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
      </div>
      <SessionList
        data={d}
        archive={archive}
        query={query}
        current={id}
        context={showContext}
        open={(key) => {
          navigate(key)
          menu(false)
          rename(false)
        }}
      />
      {plugins.sidebar}
    </>
  )
  return (
    <>
      {!collapsed && side(list)}
      {plugins.extras}
      {context && (
        <SessionContext
          target={context}
          actions={plugins.sessionMenu(context.session, () => setContext(null))}
          current={id}
          close={() => setContext(null)}
          copy={copyID}
          insert={(key) => requestAnimationFrame(() => composer.current.insertID?.(key))}
        />
      )}
      {copied && (
        <Notice className="copied" role="status">
          已复制会话 ID
        </Notice>
      )}
      <main className="chat">
        <div className="top row">
          <Icon title="切换侧栏" icon={PanelLeft} onClick={() => collapse(!collapsed)} />
          {current?.parentID && (
            <Icon title="返回父会话" icon={ArrowLeft} onClick={() => go(current.parentID)} />
          )}
          <span className="crumb">{leaf(directory)}</span>
          <span className="dim">/</span>
          {renaming ? (
            <form
              className="rename"
              onSubmit={(e) => {
                e.preventDefault()
                const name = e.target.elements.title.value.trim()
                if (name) action('rename', name)
              }}
            >
              <Input autoFocus name="title" aria-label="会话名称" defaultValue={current?.title} />
              <Button type="submit" variant="neutral" size="sm">
                保存
              </Button>
            </form>
          ) : (
            <b
              className="sessionTitle"
              title={current?.id}
              onContextMenu={(e) => showContext(e, current)}
              onDoubleClick={() => current && rename(true)}
            >
              {current?.title || '新会话'}
            </b>
          )}
          {current && (
            <Icon
              icon={Ellipsis}
              title="会话操作"
              active={options}
              onClick={() => menu(!options)}
            />
          )}
          {options && current && (
            <>
              <div className="dismiss" onClick={() => menu(false)} />
              <div className="actions">
                <button title={id} onClick={() => copyID(id)}>
                  <Copy size={15} />
                  复制会话 ID
                </button>
                {[
                  [Pencil, '重命名', 'rename'],
                  [GitFork, '分叉会话', 'fork'],
                  [Settings2, '压缩上下文', 'summarize'],
                  [ArchiveRestore, current.time.archived ? '恢复会话' : '归档会话', 'archive'],
                  [Trash2, '删除会话', 'delete'],
                ].map(([Glyph, label, name]) => (
                  <button
                    key={name}
                    disabled={!online || (busy && name !== 'rename')}
                    onClick={() => {
                      menu(false)
                      name === 'rename' ? rename(true) : action(name)
                    }}
                  >
                    <Glyph size={15} />
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="spacer" />
          {online && (!d.live || !d.configReady) && <small>同步中</small>}
          <Icon icon={Server} title="服务端操作" disabled={!online} onClick={() => manage({})} />
          <Icon
            icon={RotateCw}
            title="刷新"
            disabled={!online}
            onClick={() => {
              reloadConfig()
              reconcile()
            }}
          />
          {[
            [FolderTree, '文件', 'files'],
            [FileDiff, '变更', 'changes'],
            [SquareTerminal, '终端', 'terminal'],
            [Wrench, '工具', 'tools'],
          ].map(([Glyph, title, name]) => (
            <Icon
              key={name}
              title={title}
              icon={Glyph}
              active={tab === name}
              onClick={() => {
                if (tab === name) link(null)
                setTab(tab === name ? '' : name)
              }}
            />
          ))}
        </div>
        <Transcript
          key={id}
          messageButton={plugins.messageButton}
          messageContext={plugins.messageContext}
          {...{ d, session: current, action, edit, navigate, manage, directory, online, openFile }}
          onMention={(path) => composer.current.mention(path)}
        />
        {operation && online && (
          <ServerActions
            {...{ seed: operation, api, d, draft, directory, sessionID: id, changed }}
            close={() => manage(null)}
          />
        )}
        <footer className="page">
          {online && childRequest && (
            <button className="childRequest" onClick={() => go(childRequest.id)}>
              <span>{childRequest.title || '子会话'}</span>待处理
            </button>
          )}
          {current?.revert && (
            <button disabled={!online} onClick={() => action('unrevert')}>
              恢复已撤销的更改
            </button>
          )}
          {!!todos.length && (
            <div className="todos">
              <button onClick={() => tasks(!showTasks)}>
                <ListChecks size={15} />
                任务 {todos.filter((t) => t.status === 'completed').length}/{todos.length}
              </button>
              {showTasks &&
                todos.map((t, i) => (
                  <div key={i}>
                    {t.status === 'completed' ? '✓' : '·'} {t.content}
                  </div>
                ))}
            </div>
          )}
          {requests.slice(0, 1).map((item) => (
            <Approval
              key={item.id}
              {...{ item, api, report, reconcile, directory, attempts }}
              renderAction={plugins.renderAction}
            />
          ))}
          {busy && (
            <div className="running row">
              <LoaderCircle size={14} className="spin" />
              {stopping ? '正在停止' : status === 'retry' ? '服务端正在重试' : '正在执行'}
            </div>
          )}
          <Composer
            {...{
              api,
              consultation,
              d,
              sessionID: id,
              draft,
              directory,
              online: canSubmit,
              submit,
              busy,
              sending,
              stopping,
              report,
              update,
            }}
            permissionControl={plugins.controls}
            handle={composer}
            stop={() => action('abort')}
            compact={() => action('summarize')}
          />
        </footer>
      </main>
      {tab && (
        <Inspector
          pluginPanel={plugins.panel}
          pluginActions={plugins.inspector}
          {...{ inspectorWidth, resizeInspector, collapsed }}
          {...{ api, directory, sessionID: id, tab, online, linkedFile, manage, panelVersion }}
          onTab={setTab}
          onClose={() => {
            setTab('')
            link(null)
          }}
          revision={d.revision}
          onMention={(...args) => composer.current.mention(...args)}
        />
      )}
    </>
  )
}
