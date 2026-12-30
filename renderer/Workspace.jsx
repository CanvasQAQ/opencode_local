import { Button } from '@/components/ui/button'
import { messagesBefore } from '@/sync/message-ordering'
import { cliEngine, defaultEngine, engines } from '../desktop/engines.cjs'
import { EngineMark } from './EngineIcon'
import NewSession from './NewSession'
import { SessionContext } from './SessionList'
import { sessionFamily } from './sessions.mjs'
import ServerActions from './ServerActions'
import ServiceMenu, { operationProgress } from './ServiceMenu'
import { Notice } from './Feedback'
import { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import {
  CircleCheck,
  FolderPlus,
  Forward,
  Play,
  Ellipsis,
  X,
  PanelLeft,
  FolderTree,
  FileDiff,
  SquareTerminal,
  Wrench,
  LoaderCircle,
  ArrowLeft,
} from 'lucide-react'
import { defaultsFor, post, useDirectory } from './sync'
import { Approval, Icon, Transcript } from './Messages'
import Composer from './Composer'
import { cliPhase } from './CliControls'
import { draftOf, hasUnsentWork } from './outbox.mjs'
import Sidebar from './Sidebar'
import Settings from './Settings'
import { usePanelSizes } from './ResizablePanel'
import ProjectName from './ProjectName'
import { projectLabels, orderedProjects } from './projects.mjs'
import { Handoff, handoffText } from './Handoff'
import Inspector from './Inspector'
import { useProjectPlugins } from './PluginProject'
import { useConsultation } from './useConsultation'
import TodoList from './TodoList'
import { todoProgress } from './todos.mjs'
import { responseProgress } from './turn-activity.mjs'

export default function Workspace({ host, collapsed, collapse }) {
  const { desk, ctx, profile, status, disconnect, error, serviceError } = host
  const { directory, sessionID } = ctx
  const project = host.projects.get(directory)
  const search = useRef()
  const picker = desk.picker
  const [reloaded, setReloaded] = useState(null)
  const [reloadVersion, reloadProject] = useState(0)
  const online = status.phase === 'online'
  const stopped = status.phase === 'stopped'
  const progress = operationProgress(host)
  const sidebarHidden = collapsed && project
  const panels = usePanelSizes(host, sidebarHidden)
  const retryable = status.phase === 'offline' || (status.phase === 'idle' && status.error)
  function report(message) {
    host.error = message
    desk.changed()
  }
  useEffect(() => {
    if (!reloaded) return
    if (!online || error || reloaded !== directory) {
      setReloaded(null)
      return
    }
    const timer = setTimeout(() => setReloaded(null), 2400)
    return () => clearTimeout(timer)
  }, [reloaded, online, error, directory])
  async function service(action) {
    if (progress) return
    setReloaded(null)
    const result = await desk.control(host, action, action === 'reload' ? directory : undefined)
    if (result?.reloaded === true && project?.online && project.api.route === status.route) {
      project.reloadConfig()
      void project.reconcile()
      if (host.ctx.directory !== directory) return
      reloadProject((n) => n + 1)
      setReloaded(directory)
    }
  }
  useEffect(() => {
    function hot(event) {
      if (!(event.metaKey || event.ctrlKey) || document.querySelector('dialog[open]') || picker)
        return
      const key = event.key.toLowerCase()
      if (!project && key === 'n') {
        event.preventDefault()
        desk.pick(host, '')
        return
      }
      if (key !== 'k') return
      event.preventDefault()
      collapse(false)
      if (search.current) search.current.focus()
      else requestAnimationFrame(() => search.current?.focus())
    }
    addEventListener('keydown', hot)
    return () => removeEventListener('keydown', hot)
  }, [collapse, picker, project, host, desk])
  const side = (list, inspecting) => {
    const controls = (
      <ServiceMenu
        inSidebar={!sidebarHidden}
        profile={profile}
        status={status}
        onAction={service}
        disabled={!!progress}
        canReload={project?.online}
        onDisconnect={host.attached ? disconnect : undefined}
        onManage={list?.manage}
        onRefresh={list?.refresh}
      />
    )
    return sidebarHidden ? (
      controls
    ) : (
      <Sidebar
        {...{ host, controls, list, search }}
        add={() => desk.pick(host)}
        size={panels.sidebar(inspecting)}
      />
    )
  }
  return (
    <div className="workspace" data-online={online}>
      {project ? (
        <Project
          key={directory}
          project={project}
          online={project.online}
          report={project.report}
          {...{
            directory,
            sessionID,
            reloadVersion,
            side,
            collapsed,
            collapse,
          }}
          drafts={host.drafts}
          profileID={profile.id}
          attempts={host.attempts}
          inspectorSize={panels.inspector}
          navigate={(id) => desk.select(host, directory, id)}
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
            <Button onClick={() => desk.pick(host)}>添加项目</Button>
          </div>
        </>
      )}
      {(!online || progress) &&
        !desk.adding &&
        !desk.settings &&
        !picker &&
        (serviceError ||
          status.error ||
          stopped ||
          progress ||
          status.phase === 'reconnecting') && (
          <Notice
            className="row serviceNotice"
            role={!progress && (serviceError || status.error) ? 'alert' : 'status'}
          >
            {progress && <LoaderCircle className="spin" size={15} />}
            <span>
              {progress ||
                serviceError ||
                status.error ||
                (stopped
                  ? '服务已停止'
                  : status.phase === 'connecting'
                    ? '正在连接…'
                    : status.cause
                      ? status.cause + ' 正在重新连接（' + status.attempts + '/4）…'
                      : '连接中断，正在重新连接…')}
            </span>
            {(progress || serviceError || status.error || status.phase === 'reconnecting') && (
              <button className="logLink" onClick={() => desk.showLog(host.id)}>
                查看日志
              </button>
            )}
            {!progress && stopped && (
              <Button size="sm" onClick={() => service('start')}>
                <Play size={14} />
                启动服务
              </Button>
            )}
            {!progress && retryable && (
              <Button size="sm" onClick={() => desk.ensure(host)}>
                重试
              </Button>
            )}
          </Notice>
        )}
      {online && !progress && (serviceError || error) && (
        <Notice className="row error" role="alert">
          <span>{serviceError || String(error)}</span>
          {(serviceError ||
            (project && !project.online) ||
            /\bHTTP \d{3}\b|响应超时|响应读取中断|连接中断/.test(error)) && (
            <button className="logLink" onClick={() => desk.showLog(host.id)}>
              查看日志
            </button>
          )}
          {project && !project.online && (
            <Button
              size="sm"
              onClick={() => {
                report('')
                host.verify(directory)
              }}
            >
              重试
            </Button>
          )}
          <Icon
            icon={X}
            title="关闭提示"
            onClick={() => {
              if (serviceError) {
                host.serviceError = ''
                desk.changed()
              } else report('')
            }}
          />
        </Notice>
      )}
      {online && !progress && !error && reloaded && reloaded === directory && (
        <Notice className="row copied" role="status">
          <CircleCheck size={15} />
          项目已重新加载
        </Notice>
      )}
    </div>
  )
}
function Project({
  project,
  directory,
  sessionID: id,
  navigate,
  inspectorSize,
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
  const engine = cliEngine(id)
  const isNew = !id || id === engine?.draft
  const { api, d, refresh, reconcile, update, reloadConfig } = useDirectory(
    project,
    engine ? null : id,
  )
  const { host, cli } = project
  const chat = engine ? cli.d : d
  const [handoff, transfer] = useState(null)
  const [context, setContext] = useState(null)
  const [copied, setCopied] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(''), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  const showContext = useCallback((e, session, rename = false) => {
    if (!session) return
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    const anchored = e.type === 'click'
    setContext({
      id: session.id,
      top: anchored && !e.currentTarget.closest('.sidebar'),
      rename,
      x: anchored ? rect.left : e.clientX || rect.left + 10,
      y: anchored ? rect.bottom + 4 : e.clientY || rect.bottom,
    })
  }, [])
  async function copyID(value) {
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
    [archive, archived] = useState(false)
  const row = useMemo(
    () => projectLabels(orderedProjects(host.desk)).find((r) => r.project === project),
    [project, host.desk.version()],
  )
  useEffect(() => {
    if (host.desk.terminal === project) {
      host.desk.terminal = null
      setTab('terminal')
    }
  })
  const openFile = useCallback((file) => {
    link(file)
    setTab('files')
  }, [])
  const transcript = useRef()
  const composer = useRef({}),
    alive = useRef(true)
  const sid = useRef(id)
  sid.current = id
  const draft = draftOf(drafts, prefix + id)
  const { sending, stopping } = draft
  const canSubmit = engine ? cli.canSend(id) : project.canSend(id)
  const current = engine
    ? cli.sessions.get(id)
    : d.session.find((s) => s.id === id) ||
      (!d.ready && d.cached.find((s) => s.id === id)) ||
      undefined
  const missing = !isNew && d.ready && !d.loadingDrafts && !current && !sending
  const orphan = missing && hasUnsentWork(draft)
  function recoverDraft() {
    const newID = engine?.draft || ''
    const target = draftOf(drafts, prefix + newID)
    if (target.sending || draft.queue.length || draft.consultation?.controller) return
    target.text = [target.text, draft.text].filter(Boolean).join('\n\n')
    target.files = [...target.files, ...draft.files]
    draft.text = ''
    draft.files = []
    project.disk.draft(newID, target.text)
    project.disk.draft(id, '')
    go(newID)
    composer.current.focus?.()
  }
  const target =
    context && (cli.sessions.get(context.id) || d.session.find((s) => s.id === context.id))
  const nativeMenu = !engine && !cliEngine(target?.id)
  function closeContext() {
    setContext((open) => (open === context ? null : open))
  }
  const consultation = useConsultation({
    host,
    api,
    d,
    draft,
    id,
    directory,
    profileID,
    online: !engine && canSubmit,
    reloadVersion,
    submit,
    report,
    update,
  })
  const plugins = useProjectPlugins({
    d,
    reloadConfig,
    current: engine ? undefined : current,
    id: engine ? '' : id,
    api,
    online,
    background: !!engine,
    directory,
    profileID,
    attempts,
    reconcile,
    update,
    report,
    draft: engine ? undefined : draft,
    composer: engine ? undefined : composer,
    setTab,
    tab,
    collapse,
  })
  const status = chat.session_status[id]?.type
  function running(key) {
    if (cliEngine(key)) return cli.runs.has(key)
    return (
      drafts[prefix + key]?.stopping ||
      d.awaitingStatus.has(key) ||
      ['busy', 'retry'].includes(d.session_status[key]?.type)
    )
  }
  function locked(key) {
    const item = drafts[prefix + key]
    return !!(
      running(key) ||
      item?.sending ||
      item?.consultation?.controller ||
      d.permission[key]?.length ||
      d.question[key]?.length
    )
  }
  const busy = engine ? cli.runs.has(id) || stopping : online && !!id && running(id)
  useEffect(() => {
    if (engine && online) void cli.loadModels(id)
  }, [engine, cli, id, online, api.route])
  const todos = chat.todo[id]
  const progress = useMemo(() => todoProgress(todos), [todos])
  const requests =
    !engine && d.statusReady ? [...(d.permission[id] || []), ...(d.question[id] || [])] : []
  let family
  const childRequest =
    !engine &&
    id &&
    d.statusReady &&
    d.session.find((s) => {
      if (!s.parentID || s.id === id || !(d.permission[s.id]?.length || d.question[s.id]?.length))
        return false
      family ??= sessionFamily(d.session, id)
      return family.has(s.id)
    })
  const marker = current?.revert?.messageID
  const branch = !engine && project.history?.forkState(id)
  const messages = branch ? [] : chat.message[id] || []
  const rows =
    marker && !messages.some((m) => m.id === marker) ? [] : messagesBefore(messages, marker)
  const last = rows.at(-1)
  // The last task snapshot may still say in_progress after the answer arrives.
  // Don't hand the spinner back to it while waiting for session.idle.
  const activeReply = useRef()
  const activity = responseProgress(last, {
    busy: busy && (engine || d.live),
    submitting: !engine && d.awaitingStatus.has(id) && status !== 'busy' && status !== 'retry',
    stopping,
    retry: status === 'retry',
    waiting: requests.length
      ? requests[0].questions
        ? '等待回答'
        : '等待审批'
      : childRequest && '等待处理子会话',
    task: progress?.current >= 0 && (!last || activeReply.current !== last.id),
  })
  useEffect(() => {
    if (!busy) activeReply.current = undefined
    else if (activity?.target === 'turn') activeReply.current = last.id
  }, [busy, activity?.target, last?.id])
  function go(sessionID = '') {
    setContext(null)
    report('')
    navigate(sessionID)
    archived(false)
    filter('')
  }
  useEffect(() => {
    if (engine) {
      // Project removal can activate another project's saved selection
      // without a sidebar click.
      if (!isNew) cli.select(id)
    }
    const seen = () => d.reminders?.seen(id)
    if (document.hasFocus()) seen()
    window.addEventListener('focus', seen)
    return () => {
      window.removeEventListener('focus', seen)
      d.reminders?.leave(id)
    }
  }, [d, id])
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )
  useEffect(() => {
    if (missing && !orphan) go(engine?.draft || '')
  }, [id, missing, orphan])
  useEffect(() => {
    function hot(e) {
      if ((!e.metaKey && !e.ctrlKey) || document.querySelector('dialog[open]')) return
      const key = e.key.toLowerCase()
      if (key === 'n') {
        e.preventDefault()
        go()
        composer.current.focus?.()
      }
      if (key === 'b') {
        e.preventDefault()
        collapse(!collapsed)
      }
    }
    addEventListener('keydown', hot)
    return () => removeEventListener('keydown', hot)
  })
  async function action(name, value, menuID) {
    const key = menuID ?? id
    if (cliEngine(key)) {
      const item = cli.sessions.get(key)
      if (!item || !online) return
      if (name === 'rename') return cli.rename(key, value)
      if (name !== 'delete' || cli.runs.has(key)) return
      const other = drafts[prefix + key]
      if (other && hasUnsentWork(other)) return report('移除会话前请先处理未发送的草稿')
      if (!confirm('从本机移除「' + item.title + '」及其聊天记录？远端会话会保留。')) return
      return cli.remove(key)
    }
    const session = d.session.find((s) => s.id === key)
    if (!session || !online || !d.ready || !alive.current) return
    if (menuID && name !== 'rename' && locked(key)) return
    const url = '/session/' + encodeURIComponent(key)
    const selected = () => alive.current && key === id && sid.current === key
    const label = '「' + (session.title || '未命名会话') + '」'
    try {
      if (name === 'delete') {
        for (const related of sessionFamily(d.session, key)) {
          const pending = drafts[prefix + related]
          if (locked(related) || (pending && hasUnsentWork(pending)))
            throw Error('该会话或子会话有进行中的任务或未发送的内容，请先处理')
        }
        if (!confirm('永久删除会话' + label + '及关联的子会话和记录？\n' + key)) return
        await api(url, { method: 'DELETE' })
        if (selected()) go()
      } else if (name === 'archive' || name === 'rename') {
        await api(url, {
          method: 'PATCH',
          body:
            name === 'rename'
              ? { title: value }
              : { time: { archived: session.time?.archived ? 0 : Date.now() } },
        })
        if (name === 'rename') {
          if (alive.current) void reconcile(false)
          return true
        }
        if (selected()) go()
      } else if (name === 'fork') {
        const result = await project.history.fork(key, () =>
          post(api, url + '/fork', { messageID: value }),
        )
        if (!result || project.api !== api) return
        await refresh()
        if (selected() && project.api === api) go(result.id)
        return
      } else if (name === 'summarize') {
        const item = drafts[prefix + key]
        const last = d.message[key]?.findLast((m) => m.role === 'user' && m.model)?.model
        const modelKey =
          item?.model ||
          defaultsFor(d, key, item?.agent).model ||
          (last && last.providerID + '/' + last.modelID)
        const model = d.models.find((m) => m.key === modelKey)
        if (!model) throw Error('请先打开该会话，在输入栏选择压缩使用的模型')
        const prompt = selected()
          ? '压缩当前会话上下文？'
          : '使用 ' + model.key + ' 压缩会话' + label + '的上下文？\n' + key
        if (!confirm(prompt)) return
        await post(api, url + '/summarize', {
          modelID: model.id,
          providerID: model.providerID,
          auto: false,
        })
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
      if (alive.current) await reconcile(selected() && name !== 'archive' && name !== 'delete')
    } catch (e) {
      if (alive.current) report(e.message)
    }
  }
  function stop() {
    if (engine) return cli.stop(id)
    consultation.stop()
    return project.outbox.stop(id)
  }
  function submit(options) {
    if (host.operation) return
    // An idle "send now" click must never interrupt a task started since render.
    if (options?.queued && !busy && running(id)) return
    const result = engine ? cli.submit(id, options) : project.outbox.submit(id, options)
    const interrupting = options?.interrupt && draft.interrupting
    if (interrupting && !engine) consultation.stop()
    if (!options?.receipt && (interrupting || (engine ? !busy && cli.runs.has(id) : draft.sending)))
      transcript.current?.follow()
    return result
  }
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
        enqueue: busy,
        custom: { text, files, agent: draft.agent, model: draft.model, variant: draft.variant },
      })
    if ((draft.text || draft.files.length) && !confirm('替换当前草稿？')) return
    Object.assign(draft, { text, files })
    project.disk.draft(id, text)
    update()
    composer.current.focus()
  }
  const open = useCallback(
    (key) => {
      host.desk.select(host, directory, key)
      filter('')
      setContext(null)
    },
    [host, directory],
  )
  const list = {
    archive,
    query,
    filter,
    manage: () => manage({}),
    refresh() {
      reloadConfig()
      if (project.online) reconcile('reset')
      else void host.verify(directory)
    },
    showContext,
    open,
    create() {
      go()
      composer.current.focus?.()
    },
    toggleArchive() {
      archived(!archive)
      if (!archive) {
        d.includeArchives = true
        refresh().catch((e) => report(e.message))
      }
    },
    extras: plugins.sidebar,
    status: plugins.status,
  }
  return (
    <>
      {!collapsed && side(list, !!tab)}
      {plugins.extras}
      {handoff && <Handoff host={host} source={handoff} close={() => transfer(null)} />}
      {target && (
        <SessionContext
          target={context}
          session={target}
          actions={
            <>
              {target.id === id && (engine || d.ready) && (
                <>
                  {engines
                    .filter((other) => other !== (engine || defaultEngine))
                    .map((other) => (
                      <button
                        key={other.value}
                        onClick={() => {
                          closeContext()
                          transfer({ targetEngine: other, text: handoffText(chat, target) })
                        }}
                      >
                        <Forward size={15} />
                        交接给 {other.label}
                      </button>
                    ))}
                  {host.desk.hosts.size > 1 && (
                    <button
                      onClick={() => {
                        closeContext()
                        transfer({ text: handoffText(chat, target) })
                      }}
                    >
                      <Forward size={15} />
                      交接到其他主机
                    </button>
                  )}
                </>
              )}
              {nativeMenu && !context.top && plugins.sessionMenu(target, closeContext)}
            </>
          }
          online={online}
          busy={locked(target.id)}
          run={(name, value) => action(name, value, target.id)}
          close={closeContext}
          copy={copyID}
          insert={
            nativeMenu &&
            target.id !== id &&
            ((key) =>
              requestAnimationFrame(() => {
                if (sid.current === id) composer.current.insertID?.(key)
              }))
          }
        />
      )}
      {copied && (
        <Notice className="copied" role="status">
          已复制会话 ID
        </Notice>
      )}
      <main className={isNew ? 'chat composing' : 'chat'}>
        <div className="top row">
          {collapsed && (
            <>
              <Icon
                title="展开侧栏"
                aria-keyshortcuts="Meta+B Control+B"
                icon={PanelLeft}
                onClick={() => collapse(false)}
              />
              <Settings desk={host.desk} />
              {side(list)}
            </>
          )}
          {current?.parentID && (
            <Icon title="返回父会话" icon={ArrowLeft} onClick={() => go(current.parentID)} />
          )}
          {!isNew && row && (
            <ProjectName
              row={row}
              className="crumb row"
              tabIndex={0}
              aria-label={directory + ' · ' + row.address}
            >
              <span>{row.name}</span>
              {row.detail && <small>{row.detail}</small>}
            </ProjectName>
          )}
          {!isNew && (
            <>
              <span className="dim">/</span>
              <EngineMark engine={engine} />
            </>
          )}
          <b
            className="sessionTitle"
            title={current && [current.title, current.id].filter(Boolean).join(' · ')}
            onContextMenu={(e) => showContext(e, current)}
            onDoubleClick={(e) => online && showContext(e, current, true)}
          >
            {current?.title || (orphan ? '本地草稿' : isNew ? '新会话' : '会话')}
          </b>
          {current && online && d.ready && (
            <Icon
              icon={Ellipsis}
              title="会话操作"
              aria-haspopup="dialog"
              aria-expanded={!!context?.top}
              active={context?.top}
              onClick={(e) => showContext(e, current)}
            />
          )}
          <div className="spacer" />
          {!online &&
            ['idle', 'connecting', 'online'].includes(host.status.phase) &&
            !host.status.error &&
            !host.operation &&
            !host.error &&
            (host.status.phase === 'idle' ? (
              <button className="connectNow" onClick={() => host.desk.ensure(host)}>
                连接
              </button>
            ) : (
              <small className="row connecting">
                <LoaderCircle size={13} className="spin" />
                {host.status.phase === 'online' ? '同步中' : '正在连接'}
              </small>
            ))}
          {online && (!d.live || !d.statusReady || !d.configReady) && <small>同步中</small>}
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
              aria-pressed={tab === name}
              onClick={() => {
                if (tab === name) link(null)
                setTab(tab === name ? '' : name)
              }}
            />
          ))}
        </div>
        {!isNew && (
          <Transcript
            key={id}
            ref={transcript}
            history={engine ? cli.history : project.history}
            disk={project.disk}
            route={api.route}
            emptyLabel={engine && current?.linked ? '本机没有这段会话的聊天记录' : undefined}
            localHistory={!!engine}
            branch={branch}
            retryBranch={() => {
              report('')
              void project.history.load(id)
            }}
            rows={rows}
            progress={activity}
            phase={engine && busy ? cliPhase(cli.runs.get(id).turn, engine) : ''}
            onUsePlan={
              engine && !busy && draft.agent !== 'agent'
                ? () => {
                    draft.agent = 'agent'
                    if (!draft.text.trim()) {
                      draft.text = '请按上面的计划执行。'
                      project.disk.draft(id, draft.text)
                    }
                    update()
                    composer.current.focus()
                  }
                : undefined
            }
            edit={host.operation ? undefined : edit}
            {...(!engine && {
              action,
              navigate,
              manage,
              messageButton: plugins.messageButton,
              messageContext: plugins.messageContext,
            })}
            {...{
              d: chat,
              session: current || { id },
              directory,
              online: online && d.ready,
              openFile,
            }}
            onMention={(path) => composer.current.mention(path)}
          />
        )}
        {operation && online && (
          <ServerActions
            {...{ seed: operation, api, d, directory, changed }}
            draft={engine ? { text: '', files: [] } : draft}
            sessionID={engine ? '' : id}
            close={() => manage(null)}
          />
        )}
        <footer className="page">
          {isNew && (
            <NewSession project={project} engine={engine} onEngine={(next) => go(next.draft)} />
          )}
          {orphan && (
            <div className="row orphanDraft" role="status">
              远端会话不可用，草稿仍在本机
              <div className="spacer" />
              <Button
                size="sm"
                variant="neutral"
                disabled={
                  draft.queue.length > 0 ||
                  !!draft.consultation?.controller ||
                  drafts[prefix + (engine?.draft || '')]?.sending
                }
                onClick={recoverDraft}
              >
                追加到新会话草稿
              </Button>
            </div>
          )}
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
          {progress && (
            <TodoList
              key={id}
              progress={progress}
              running={activity?.target === 'task'}
              composer={composer}
            />
          )}
          {requests.slice(0, 1).map((item) => (
            <Approval
              key={item.id}
              responses={d.answers}
              toolParts={item.tool && d.part[item.tool.messageID]}
              {...{ item, api, report, reconcile, directory, attempts }}
              renderAction={plugins.renderAction}
            />
          ))}
          <Composer
            engine={engine}
            refreshModels={engine && online ? () => cli.loadModels(id, true) : undefined}
            saveDraft={project.disk.draft}
            flushDrafts={project.disk.flushDrafts}
            {...{
              api,
              consultation: engine ? null : consultation,
              d: chat,
              sessionID: id,
              draft,
              directory,
              online: !host.operation && (canSubmit || (!!engine && busy)),
              submit,
              busy,
              sending,
              stopping,
              report,
              update,
            }}
            permissionControl={!engine && plugins.controls}
            handle={composer}
            stop={stop}
            canInterrupt={engine ? !!cli.runs.get(id)?.ready : d.live && !d.awaitingStatus.has(id)}
            compact={() => action('summarize')}
          />
        </footer>
      </main>
      {tab && (
        <Inspector
          pluginPanel={plugins.panel}
          pluginActions={plugins.inspector}
          size={inspectorSize}
          {...{
            api,
            directory,
            sessionID: engine ? '' : id,
            tab,
            online,
            linkedFile,
            manage,
            panelVersion,
          }}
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
