import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import lockManager from './permission-lock.cjs'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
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
} from 'lucide-react'
import ChatFiles, { ChatText, ChatAttachment, ToolFile } from './ChatFiles'
import { messagesBefore } from '@/sync/message-ordering'
import { getVisiblePermissionPatterns } from '@/components/chat/permissionCardPatterns'
import 'katex/dist/katex.min.css'
import { post } from './sync'
import { LocalRows } from './LocalRows'
import { initialHistorySize } from './history.mjs'
import { copyContent } from './message-copy'
import { formatDuration, groupTurns, hasLiveActivity, turnSummary } from './turn-activity.mjs'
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
const toolStatus = {
  completed: '已完成',
  running: '运行中',
  error: '失败',
  pending: '等待中',
  ended: '已结束',
  stopped: '已停止',
}
function Part({ part, user, navigate, turn, complete, last, onlyThought }) {
  if (part.type === 'text' && part.text)
    return <ChatText text={part.text} user={user} turn={turn} preview={!user && complete} />
  if (part.type === 'reasoning' && !user) {
    if (onlyThought) return <ChatText text={part.text} turn={turn} />
    const live = last && !complete && !part.closed && !part.time?.end
    const seconds = Math.round((part.time?.end - part.time?.start) / 1000)
    const label = live ? '思考中' : seconds > 0 ? '已思考 ' + seconds + ' 秒' : '已思考'
    const icon = live ? <LoaderCircle className="spin" size={14} /> : <Brain size={15} />
    const summary = (
      <>
        {icon}
        {label}
      </>
    )
    if (!part.text?.trim()) return live && <div className="row dim">{summary}</div>
    return (
      <DeferredDetails className="reasoning" summary={summary}>
        <ChatText text={part.text} turn={turn} />
      </DeferredDetails>
    )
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
    const status = complete && ['running', 'pending'].includes(s.status) ? 'ended' : s.status
    const title = [part.tool, s.title || s.input?.command || s.input?.filePath]
      .filter(Boolean)
      .join('  ')
    return (
      <DeferredDetails
        className="tool"
        summaryOnly={part.summaryOnly}
        summary={
          <>
            {status === 'running' ? (
              <LoaderCircle size={14} className="spin" />
            ) : (
              <Terminal size={15} />
            )}
            <span title={title}>{title}</span>
            <small className={status === 'error' ? 'error' : undefined}>
              {toolStatus[status] || status}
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
    : visible
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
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
      {onUsePlan && complete && !m.error && (m.cli?.hasPlan || m.cli?.mode === 'plan') && (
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
function Message({ item, trace, grouped, actions, onUsePlan }) {
  const { m, parts, complete, body, activity, visible } = item
  const user = m.role === 'user'
  const record = user && readRecord(parts)
  const processOnly = !user && !body.length && !m.error && activity.length > 0
  const shown = trace ? activity : body
  if (trace ? !activity.length : processOnly) return null
  if (!user && !trace && !shown.length && !m.error && !complete) return null
  const content = (
    <>
      {record ? (
        <ConsultationRecord {...record} />
      ) : (
        shown.map((p, i) => (
          <Part
            key={p.id || i}
            part={p}
            user={user}
            navigate={actions.navigate}
            turn={m.id}
            complete={complete}
            last={p === visible.at(-1)}
            onlyThought={!grouped && activity.length === 1}
          />
        ))
      )}
      {!trace && m.error && (
        <p className="row error">
          <CircleAlert size={15} />
          {m.error.data?.message || m.error.name}
        </p>
      )}
      {trace === processOnly && (
        <MessageActions
          item={item}
          visible={user ? visible : shown}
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

function ActivityLabel({ turn, running, hint, started }) {
  // Before the first tool or thought there is no detail to open yet.
  const summary = turn
    ? turnSummary(turn, Date.now(), running)
    : { live: true, duration: formatDuration(Date.now() - started) }
  const { label, count, changedFiles, failed, stopped, parallel, live, duration } = summary
  // Tick just this label. Streaming and elapsed time must not remount an
  // expanded tool or re-render a long transcript every second.
  const [, tick] = useState(0)
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [live])
  const Icon = live ? LoaderCircle : failed ? CircleAlert : ListChecks
  return (
    <>
      <Icon size={15} className={live ? 'spin' : undefined} aria-hidden="true" />
      <span role={live ? 'status' : undefined}>
        {(live && hint) || label}
        {live && !hint && parallel > 1 && ' · ' + parallel + ' 项并行'}
        {!live && count > 0 && ' · ' + count + ' 次调用'}
        {!live && changedFiles > 0 && ' · 修改了 ' + changedFiles + ' 个文件'}
        {failed > 0 && <span className="error"> · {failed} 次失败</span>}
        {stopped && !turn.items.at(-1).m.error && ' · 已停止'}
      </span>
      {duration && <time>· {duration}</time>}
    </>
  )
}

function Turn({ turn, running, hint, onUsePlan, ...actions }) {
  const { items } = turn
  const { m } = items[0]
  const user = m.role === 'user'
  const grouped = items.length > 1
  const messages = (trace) =>
    items.map((item) => (
      <Message
        key={item.m.id}
        {...{ item, trace, grouped, actions }}
        onUsePlan={item === items.at(-1) ? onUsePlan : undefined}
      />
    ))
  return (
    <article
      data-message={m.id}
      data-turn={turn.key}
      data-cli={m.cli ? true : undefined}
      aria-label={user ? '你' : m.agent || 'OpenCode'}
      onContextMenu={grouped ? undefined : (e) => actions.messageContext?.(e, m)}
      className={user ? 'user' : 'assistant'}
    >
      {turn.hasActivity && (
        <DeferredDetails
          className="turnActivity"
          summary={<ActivityLabel {...{ turn, running, hint }} />}
        >
          <div className="turnSteps">{messages(true)}</div>
        </DeferredDetails>
      )}
      {messages(false)}
    </article>
  )
}

const nearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 90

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
  d,
  session,
  openFile,
  directory,
  online,
  emptyLabel,
  localHistory,
  onUsePlan,
  onMention,
  busy,
  hint,
  taskRunning,
  waiting,
  phase,
  history,
  disk,
  route,
  ...actions
}) {
  const id = session?.id
  const marker = session?.revert?.messageID
  const messages = d.message[id] || []
  const rows =
    marker && !messages.some((m) => m.id === marker) ? [] : messagesBefore(messages, marker)
  const page = d.coverage.get(id)
  const preview = !rows.length && !marker && d.preview.get(id)
  const loading = !!history?.loading(id) || preview?.loading
  const saved = d.scroll.get(id)
  const ref = useRef(),
    sticky = useRef(saved?.sticky ?? true),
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
  const tail = turns.at(-1)
  const running = busy && !waiting && hasLiveActivity(tail)
  const canPage = online || localHistory
  const expandable = rows.length > limit || (canPage && page && !page.complete) || preview?.more
  const lastTop = useRef(0)
  const max = useRef(limit)
  max.current = limit
  useLayoutEffect(() => {
    const el = ref.current
    if (saved && !sticky.current) el.scrollTop = saved.top
    const observer = new ResizeObserver(() => {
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
  })
  async function more() {
    const el = ref.current
    const old = el.querySelector('[data-message]')
    sticky.current = false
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
          requestAnimationFrame(() => {
            sticky.current = nearBottom(el)
          })
        }
      }}
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        sticky.current = nearBottom(el)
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
          {preview ? (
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
                running={turn.last && !!running}
                hint={hint}
                onUsePlan={turn.last ? onUsePlan : undefined}
                {...actions}
              />
            )
          })}
          {busy && !running && (!waiting || hint) && !taskRunning && (
            <div className="running row">
              <ActivityLabel
                hint={hint || phase || '正在执行'}
                started={
                  tail?.live
                    ? (tail.items[0].m.cli?.started ?? tail.items[0].m.time?.created)
                    : undefined
                }
              />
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
