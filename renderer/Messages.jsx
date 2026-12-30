import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import lockManager from './permission-lock.cjs'
import {
  Fragment,
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  Brain,
  CircleAlert,
  Ellipsis,
  GitFork,
  MessageCircleQuestion,
  RotateCcw,
  Undo2,
  Pencil,
  ChevronRight,
  ShieldCheck,
  Terminal,
  LoaderCircle,
  ListChecks,
  Pause,
  CircleStop,
} from 'lucide-react'
import ChatFiles, { ChatText, ChatAttachment, ToolFile } from './ChatFiles'
import { getVisiblePermissionPatterns } from '@/components/chat/permissionCardPatterns'
import 'katex/dist/katex.min.css'
import { post } from './sync'
import { LocalRows } from './LocalRows'
import { initialHistorySize } from './history.mjs'
import { copyContent } from './message-copy'
import { messageText } from './message-parts.mjs'
import { formatDuration, groupTurns, isStopped, toolStatus, turnSummary } from './turn-activity.mjs'
import { ConsultationRecord } from './Consultation'
import { readRecord } from './consultation-api.mjs'
export function Icon({ icon: Glyph, title, active, ...rest }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      type="button"
      className={'icon ' + (active ? 'selected' : '')}
      title={title}
      aria-label={title}
      {...rest}
    >
      <Glyph size={16} />
    </Button>
  )
}
function DeferredDetails({ className, summary, children, summaryOnly }) {
  const [opened, setOpened] = useState(false)
  if (summaryOnly) return <div className={className + ' summaryOnly'}>{summary}</div>
  return (
    <details className={className}>
      <summary onClick={() => setOpened(true)}>
        {summary}
        <ChevronRight size={14} className="disclosureArrow" aria-hidden="true" />
      </summary>
      {opened && children}
    </details>
  )
}
const ToolBlock = memo(function ToolBlock({ label, value, json }) {
  const text = json ? JSON.stringify(value, null, 2) : String(value)
  if (!text) return null
  return (
    <div className="copy-block">
      <pre>{text}</pre>
      <button type="button" className="copy-fragment" aria-label={label} title={label} />
    </div>
  )
})
const toolLabels = {
  completed: '已完成',
  running: '运行中',
  error: '失败',
  pending: '等待中',
  ended: '已结束',
  stopped: '已停止',
  unknown: '状态未知',
}
function Thought({ part, turn, active, onlyThought }) {
  // If the user already opened a lone thought, keep it visible when tools arrive.
  const [inlineThought] = useState(onlyThought)
  if (inlineThought) return <ChatText text={part.text} turn={turn} />
  const live = active && !part.closed && !part.time?.end
  const seconds = Math.round((part.time?.end - part.time?.start) / 1000)
  const label = live ? '思考中' : seconds > 0 ? '已思考 ' + seconds + ' 秒' : '已思考'
  return (
    <DeferredDetails
      className="reasoning"
      summary={
        <>
          <Brain size={15} />
          {label}
        </>
      }
    >
      <ChatText text={part.text} turn={turn} />
    </DeferredDetails>
  )
}
function Part({ part, user, navigate, item, progress, last, onlyThought }) {
  const {
    complete,
    m: { id: turn },
  } = item
  if (part.type === 'text' && part.text)
    return <ChatText text={part.text} user={user} turn={turn} preview={!user && complete} />
  if (part.type === 'reasoning' && !user) {
    const active = last && progress && !progress.waiting && !complete
    return <Thought {...{ part, turn, active, onlyThought }} />
  }
  if (part.type === 'file') return <ChatAttachment part={part} turn={turn} />
  if (part.type === 'agent') return <span className="fileLabel">@{part.name}</span>
  if (part.type === 'subtask')
    return <span className="fileLabel">{part.description || part.agent}</span>
  if (part.type === 'compaction') return <small>已压缩上下文</small>
  if (part.type === 'retry')
    return (
      <small className="row">
        <RotateCcw size={14} /> 第 {part.attempt} 次重试 {part.error?.data?.message}
      </small>
    )
  if (part.type === 'tool') {
    const s = part.state || {},
      sub = s.metadata?.sessionId || s.metadata?.sessionID
    const status = toolStatus(s.status, item, progress)
    const title = [part.tool, s.title || s.input?.command || s.input?.filePath]
      .filter(Boolean)
      .join('  ')
    return (
      <DeferredDetails
        className="tool"
        summaryOnly={part.summaryOnly}
        summary={
          <>
            <Terminal size={15} />
            <span title={title}>{title}</span>
            <small className={status === 'error' ? 'error' : undefined}>
              {toolLabels[status] || status}
            </small>
          </>
        }
      >
        {sub && (
          <button onClick={() => navigate(sub)}>
            打开子会话 <ChevronRight size={13} />
          </button>
        )}
        {part.file && <ToolFile path={part.file} turn={turn} />}
        <ToolBlock label="复制工具输入" value={s.input} json />
        {(s.output || s.error) && (
          <ToolBlock
            label={s.error ? '复制工具错误' : '复制工具输出'}
            value={s.error || s.output}
          />
        )}
      </DeferredDetails>
    )
  }
  return null
}
function MessageActions({
  item: { m, parts, complete },
  visible,
  record,
  action,
  edit,
  manage,
  messageButton,
  onUsePlan,
}) {
  const user = m.role === 'user'
  const text = record
    ? record.rounds.map(({ question, answer }) => question + '\n' + answer).join('\n\n')
    : messageText(visible, m.cli)
  const author = user ? '你' : m.agent || 'OpenCode'
  const copy = text && (
    <button
      type="button"
      className="icon copy-message"
      title="复制消息"
      aria-label="复制消息"
      onClick={(e) => copyContent(e.currentTarget, text)}
    />
  )
  return (
    <footer className="row messageActions">
      {!user && copy}
      {onUsePlan && complete && !m.error && (m.cli?.hasPlan ?? m.cli?.mode === 'plan') && (
        <button
          type="button"
          className="usePlan"
          onClick={onUsePlan}
          title="切换到 Agent 并准备执行指令"
        >
          转到 Agent
        </button>
      )}
      {user && !record && edit && (
        <>
          <Icon title="编辑并重新发送" icon={Pencil} onClick={() => edit(text, parts)} />
          <Icon title="重试此消息" icon={RotateCcw} onClick={() => edit(text, parts, true)} />
        </>
      )}
      {action && <Icon title="从此处分叉" icon={GitFork} onClick={() => action('fork', m.id)} />}
      {user && action && (
        <Icon title="撤销至此消息" icon={Undo2} onClick={() => action('revert', m.id)} />
      )}
      {messageButton?.(m)}
      {manage && (
        <Icon
          title="管理消息"
          icon={Ellipsis}
          onClick={() => manage({ action: '修改消息片段', messageID: m.id, parts })}
        />
      )}
      {user && copy}
      <span className={m.cli ? 'cliMeta' : undefined}>
        {!user && author}
        {m.cli &&
          [m.cli.mode, m.cli.actualModel || m.cli.model]
            .filter(Boolean)
            .map((name, i) => <span key={i}> · {name}</span>)}
        {m.time?.created && (
          <time>
            {new Date(m.time.created).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </time>
        )}
      </span>
    </footer>
  )
}

// A turn can contain several server messages. Keep each message's actions
// with its visible body, or inside the disclosure for process-only steps.
function Message({ item, trace, grouped, actions, onUsePlan, progress, tail }) {
  const { m, parts, complete, body, activity, visible } = item
  const user = m.role === 'user'
  const record = user && readRecord(parts)
  const processOnly = !user && !body.length && !m.error && activity.length > 0
  const actionsInTrace = processOnly || (!!progress && !tail && activity.length > 0)
  const deferActions = progress && tail && body.length > 0
  const shown = trace ? activity : body
  if (trace ? !activity.length : processOnly) return null
  if (!user && !trace && !shown.length && !m.error && (!complete || progress)) return null
  const content = (
    <>
      {record ? (
        <ConsultationRecord {...record} />
      ) : (
        shown.map((p, i) => (
          <Part
            key={
              p.id != null
                ? 'id:' + p.id
                : p.type === 'file'
                  ? 'file:' + i
                  : 'part:' + visible.indexOf(p)
            }
            part={p}
            user={user}
            navigate={actions.navigate}
            item={item}
            progress={tail && progress}
            last={p === visible.at(-1)}
            onlyThought={!grouped && activity.length === 1}
          />
        ))
      )}
      {!trace &&
        m.error &&
        (isStopped(m) ? (
          <p className="row dim">
            <CircleStop size={15} />
            已停止
          </p>
        ) : (
          <p className="row error" role="alert">
            <CircleAlert size={15} />
            {m.error.data?.message || m.error.name}
          </p>
        ))}
      {!deferActions && trace === actionsInTrace && (
        <MessageActions
          item={item}
          visible={user ? visible : processOnly ? activity : body}
          record={record}
          {...actions}
          onUsePlan={onUsePlan}
        />
      )}
    </>
  )
  // Keep the same trace wrapper when a second OpenCode step arrives. Replacing
  // it would close any inner details the user opened while the first step ran.
  if (!grouped && !trace) return content
  return (
    <div
      data-entry={m.id}
      onContextMenu={grouped ? (e) => actions.messageContext?.(e, m) : undefined}
    >
      {content}
    </div>
  )
}

// Keep per-second updates out of the disclosure and its live region.
function Elapsed({ started }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return <time>· {formatDuration(Math.max(0, Date.now() - started))}</time>
}

function ActivityLabel({ turn, progress, phase }) {
  const waiting = progress?.waiting
  const live = !!progress && !waiting
  const first = turn?.items[0].m
  const started = first?.cli?.started ?? first?.time?.created
  const summary = turn && turnSummary(turn, Date.now(), live)
  const { label, count, changedFiles, failed, stopped, parallel, duration } = summary || {}
  const Icon = waiting
    ? Pause
    : live
      ? LoaderCircle
      : failed
        ? CircleAlert
        : stopped
          ? CircleStop
          : ListChecks
  return (
    <>
      <Icon size={15} className={live ? 'spin' : undefined} aria-hidden="true" />
      <span role={progress ? 'status' : undefined}>
        {progress?.label ||
          label ||
          phase ||
          (turn?.items.at(-1).body.length ? '正在生成回复' : '正在处理')}
        {live && !progress.label && parallel > 1 && ' · ' + parallel + ' 项并行'}
        {!progress && count > 0 && ' · ' + count + ' 次调用'}
        {!progress && changedFiles > 0 && ' · 修改了 ' + changedFiles + ' 个文件'}
        {failed > 0 && <span className="error"> · {failed} 次失败</span>}
        {stopped && !turn.items.at(-1).m.error && ' · 已停止'}
      </span>
      {live && Number.isFinite(started) ? (
        <Elapsed started={started} />
      ) : (
        !progress && duration && <time>· {duration}</time>
      )}
    </>
  )
}

function Turn({ turn, progress, phase, onUsePlan, ...actions }) {
  const { items } = turn
  const { m } = items[0]
  const last = items.at(-1)
  const user = m.role === 'user'
  const grouped = items.length > 1
  const messages = (trace) =>
    items.map((item) => (
      <Message
        key={item.m.id}
        {...{ item, trace, grouped, actions, progress }}
        tail={item === last}
        onUsePlan={item === last ? onUsePlan : undefined}
      />
    ))
  // Move the same disclosure, including any opened tools, only when the turn
  // settles. DOM order, keyboard navigation and visual order stay identical.
  const body = <Fragment key="body">{messages(false)}</Fragment>
  const label = <ActivityLabel {...{ turn, progress, phase }} />
  const activity = turn.hasActivity ? (
    <DeferredDetails key="activity" className="turnActivity" summary={label}>
      <div className="turnSteps">{messages(true)}</div>
    </DeferredDetails>
  ) : progress ? (
    <div key="running" className="running row">
      {label}
    </div>
  ) : null
  return (
    <article
      data-message={m.id}
      data-turn={turn.key}
      data-cli={m.cli ? true : undefined}
      data-active={progress ? true : undefined}
      aria-label={user ? '你' : m.agent || 'OpenCode'}
      onContextMenu={grouped ? undefined : (e) => actions.messageContext?.(e, m)}
      className={user ? 'user' : 'assistant'}
    >
      {progress ? [body, activity] : [activity, body]}
      {progress && last.body.length > 0 && (
        <MessageActions item={last} visible={last.body} {...actions} />
      )}
    </article>
  )
}

const nearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 90

// Streaming adds text above an open trace, then moves the trace above the
// answer. While reading, follow a visible element through those changes.
function readingPosition(el) {
  const view = el.getBoundingClientRect()
  let node = document.activeElement?.closest('article[data-active] summary')
  const box = node?.getBoundingClientRect()
  if (!box || box.bottom < view.top || box.top > view.bottom) {
    node = document
      .elementFromPoint(view.left + view.width / 2, view.top + view.height / 3)
      ?.closest('.tool, .reasoning, .chat-text, .turnActivity')
  }
  if (node?.closest('article[data-active]') && el.contains(node))
    return { node, top: node.getBoundingClientRect().top }
}

// Keep the most recent page immediately available. For deep scrollback,
// mount expensive Markdown, attachments and tool views only near the viewport.
function OlderMessage({ viewport, ...props }) {
  const ref = useRef()
  const [height, hide] = useState(null)
  useLayoutEffect(() => {
    const el = ref.current
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) hide(null)
        else if (
          el.firstElementChild &&
          !el.contains(document.activeElement) &&
          !el.querySelector('details[open]') &&
          !window.getSelection()?.containsNode(el, true)
        )
          hide(el.offsetHeight)
      },
      { root: viewport.current, rootMargin: '1200px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [viewport])
  return (
    <div ref={ref} className="olderMessage" style={{ height: height ?? 'auto' }}>
      {height === null && <Turn {...props} />}
    </div>
  )
}

export function Transcript({
  ref: handle,
  d,
  session,
  openFile,
  directory,
  online,
  emptyLabel,
  localHistory,
  branch,
  retryBranch,
  onUsePlan,
  onMention,
  rows,
  progress,
  phase,
  history,
  disk,
  route,
  ...actions
}) {
  const id = session?.id
  const marker = session?.revert?.messageID
  const page = d.coverage.get(id)
  const preview = !branch && !rows.length && !marker && d.preview.get(id)
  const loading = !!history?.loading(id) || preview?.loading
  const saved = d.scroll.get(id)
  const ref = useRef(),
    sticky = useRef(saved?.sticky ?? true),
    reading = useRef(),
    anchor = useRef()
  const [limit, setLimit] = useState(saved?.limit || initialHistorySize)
  const [partsCache] = useState(() => new WeakMap())
  const turns = groupTurns(
    rows.slice(-limit).map((m) => ({
      m,
      parts: d.part[m.id] || [],
      complete: d.session_status[id]?.type === 'idle',
    })),
    partsCache,
  )
  const canPage = online || localHistory
  const expandable = rows.length > limit || (canPage && page && !page.complete) || preview?.more
  const lastTop = useRef(0)
  const max = useRef(limit)
  max.current = limit
  useImperativeHandle(
    handle,
    () => ({
      follow() {
        sticky.current = true
        reading.current = anchor.current = null
        ref.current.scrollTop = ref.current.scrollHeight
      },
    }),
    [],
  )
  useLayoutEffect(() => {
    const el = ref.current
    if (saved && !sticky.current) el.scrollTop = saved.top
    const observer = new ResizeObserver(() => {
      // A collapsed progress row can put the viewport back at the end
      // without a scroll event (for example after previewing an attachment).
      if (!anchor.current && nearBottom(el)) sticky.current = true
      if (sticky.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el.querySelector('.page'))
    observer.observe(el)
    return () => {
      if (id && (d.coverage.has(id) || d.preview.has(id)))
        d.scroll.set(id, { sticky: sticky.current, top: el.scrollTop, limit: max.current })
      observer.disconnect()
    }
  }, [id])
  useLayoutEffect(() => {
    const el = ref.current
    const item = anchor.current
    if (item && !loading) {
      const old = Array.from(el.querySelectorAll('[data-message]')).find(
        (node) => (node.dataset.turn || node.dataset.message) === item.id,
      )
      el.scrollTop += old
        ? old.getBoundingClientRect().top - item.top
        : el.scrollHeight - item.height
      anchor.current = null
      sticky.current = nearBottom(el)
    } else if (sticky.current && el) el.scrollTop = el.scrollHeight
    else if (!item && reading.current) {
      const { node, top } = reading.current
      if (node.isConnected) el.scrollTop += node.getBoundingClientRect().top - top
      if (!node.closest('article[data-active]') || !node.isConnected) reading.current = null
    }
  })
  function trackReading(el) {
    sticky.current = nearBottom(el)
    reading.current = !sticky.current && progress?.target === 'turn' && readingPosition(el)
  }
  async function more() {
    const el = ref.current
    const old = el.querySelector('[data-message]')
    sticky.current = false
    reading.current = null
    anchor.current = {
      height: el.scrollHeight,
      limit,
      id: old?.dataset.turn || old?.dataset.message,
      top: old?.getBoundingClientRect().top,
    }
    if (preview?.more) await disk.read(id, true)
    else if (rows.length > limit) setLimit((n) => n + 100)
    else if (canPage) {
      setLimit((n) => n + 100)
      await history.older(id)
    }
  }
  return (
    <div
      className="transcript"
      onClick={(e) => {
        const copy = e.target.closest('button.copy-fragment')
        if (copy) return copyContent(copy)
        // Expanding a long tool or thought at the bottom should keep the
        // disclosure in place instead of jumping to the end of its contents.
        if (e.target.closest('summary')) {
          const el = e.currentTarget
          sticky.current = false
          reading.current = null
          requestAnimationFrame(() => {
            trackReading(el)
          })
        }
      }}
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        trackReading(el)
        if (
          el.scrollTop < lastTop.current &&
          el.scrollTop < 180 &&
          !loading &&
          !anchor.current &&
          expandable
        )
          void more()
        lastTop.current = el.scrollTop
      }}
    >
      <ChatFiles key={id} {...{ directory, route, online, openFile, onMention }}>
        <div className="page">
          {expandable && (
            <button className="more" disabled={loading} onClick={more}>
              {loading ? '正在读取…' : '展开更早的消息'}
            </button>
          )}
          {branch && online ? (
            <div className="empty">
              {branch === 'failed' ? (
                <button className="more" onClick={retryBranch}>
                  重新读取分支记录
                </button>
              ) : (
                <span role="status">
                  {branch === 'copying' ? '正在分叉会话…' : '正在读取会话…'}
                </span>
              )}
            </div>
          ) : preview ? (
            <>
              <small>本地记录</small>
              <LocalRows rows={preview.rows} />
            </>
          ) : (
            !rows.length && (
              <div className="empty">
                {id && !page
                  ? canPage
                    ? '正在读取会话…'
                    : '尚无本地记录'
                  : emptyLabel || '新会话'}
              </div>
            )
          )}
          {turns.map((turn, index) => {
            const Row = turns.length - index > initialHistorySize ? OlderMessage : Turn
            return (
              <Row
                viewport={ref}
                key={turn.key}
                turn={turn}
                progress={turn.last && progress?.target === 'turn' ? progress : null}
                phase={phase}
                onUsePlan={turn.last ? onUsePlan : undefined}
                {...actions}
              />
            )
          })}
          {progress?.target === 'session' && (
            <div className="running row">
              <ActivityLabel progress={progress} />
            </div>
          )}
        </div>
      </ChatFiles>
    </div>
  )
}
// Some OpenCode versions send only patterns and a tool reference. Keep the
// original command in the approval even when the trace has never been opened.
function approvalText(item, toolParts) {
  let command = item.metadata?.command
  if (!command && item.permission === 'bash' && item.tool?.callID) {
    const tool = toolParts?.find(
      (p) =>
        p.type === 'tool' &&
        p.sessionID === item.sessionID &&
        p.messageID === item.tool.messageID &&
        p.callID === item.tool.callID,
    )
    if (typeof tool?.state?.input?.command === 'string') command = tool.state.input.command
  }
  const patterns = getVisiblePermissionPatterns(item.patterns || [], command)
  // Avoid echoing the same chain line by line. Distinct scope patterns stay visible.
  if (patterns.length > 1 && typeof command === 'string') {
    const steps = command.split('&&').map((s) => s.trim())
    if (steps.length === patterns.length && steps.every((s, i) => s === patterns[i])) return command
  }
  return [command, ...patterns].filter(Boolean).join('\n') || JSON.stringify(item.metadata, null, 2)
}

export function Approval({
  item,
  toolParts,
  responses,
  api,
  report,
  reconcile,
  renderAction,
  directory,
  attempts,
}) {
  const ask = !!item.questions
  const saved = responses.get(item.id)
  const matching = saved && saved.questions === JSON.stringify(item.questions)
  const [sending, setBusy] = useState(false),
    [answers, setAnswers] = useState(matching ? saved.answers : {}),
    [other, setOther] = useState(matching ? saved.other : {})
  useLayoutEffect(() => {
    if (ask) responses.set(item.id, { answers, other, questions: JSON.stringify(item.questions) })
  }, [item, answers, other, ask, responses])
  const key = lockManager.keyOf(directory, item)
  const lock = attempts.get(key)
  const busy = sending || (!ask && (lock?.posting || lock?.done))
  const submit = async (mode) => {
    if (!ask && !lockManager.claimManual(attempts, key)) return
    setBusy(true)
    try {
      const values = ask
        ? item.questions.map((q, i) => (other[i]?.trim() ? [other[i].trim()] : answers[i] || []))
        : null
      const result = await post(
        api,
        ask ? '/question/' + item.id + '/' + mode : '/permission/' + item.id + '/reply',
        ask ? (mode === 'reply' ? { answers: values } : {}) : { reply: mode },
      )
      if (result === false) throw Error('服务端未接受回复')
      if (!ask) attempts.set(key, { done: true })
      await reconcile()
    } catch (e) {
      if (!ask) attempts.set(key, { failed: true })
      report(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="approval">
      <strong>
        {ask ? <MessageCircleQuestion size={16} /> : <ShieldCheck size={16} />}
        {ask ? '需要你的回答' : '请求权限 · ' + item.permission}
      </strong>
      <div
        className="approval-content"
        role="region"
        aria-label={ask ? '提问内容' : '权限请求内容'}
        tabIndex={0}
      >
        {ask ? (
          item.questions.map((q, i) => (
            <div key={i}>
              <p>
                {q.header} · {q.question}
              </p>
              {q.options.map((o) => (
                <label className="choice" key={o.label}>
                  <input
                    type={q.multiple ? 'checkbox' : 'radio'}
                    name={q.multiple ? undefined : item.id + '-' + i}
                    checked={answers[i]?.includes(o.label) || false}
                    onChange={(e) => {
                      setOther({ ...other, [i]: '' })
                      setAnswers({
                        ...answers,
                        [i]: q.multiple
                          ? e.target.checked
                            ? [...(answers[i] || []), o.label]
                            : (answers[i] || []).filter((a) => a !== o.label)
                          : [o.label],
                      })
                    }}
                  />
                  {o.label}
                  {o.description && o.description !== o.label && <small>{o.description}</small>}
                </label>
              ))}
              {q.custom !== false && (
                <Input
                  aria-label="自定义回答"
                  placeholder="自定义回答"
                  value={other[i] || ''}
                  onChange={(e) => {
                    setAnswers({ ...answers, [i]: [] })
                    setOther({ ...other, [i]: e.target.value })
                  }}
                />
              )}
            </div>
          ))
        ) : (
          <pre>{approvalText(item, toolParts)}</pre>
        )}
      </div>
      <div className="row end approval-actions">
        {!ask && renderAction?.(item, busy)}
        <Button variant="destructive" size="sm" disabled={busy} onClick={() => submit('reject')}>
          拒绝
        </Button>
        {!ask && (
          <Button variant="neutral" size="sm" disabled={busy} onClick={() => submit('always')}>
            始终允许
          </Button>
        )}
        <Button
          size="sm"
          disabled={
            busy || (ask && item.questions.some((q, i) => !answers[i]?.length && !other[i]?.trim()))
          }
          onClick={() => submit(ask ? 'reply' : 'once')}
        >
          {busy ? <LoaderCircle className="spin" size={15} /> : ask ? '提交回答' : '允许一次'}
        </Button>
      </div>
    </div>
  )
}
