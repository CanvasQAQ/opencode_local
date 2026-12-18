import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import lockManager from './permission-lock.cjs'
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
} from 'lucide-react'
import ChatFiles, { ChatText, ChatAttachment } from './ChatFiles'
import { messagesBefore } from '@/sync/message-ordering'
import { getVisiblePermissionPatterns } from '@/components/chat/permissionCardPatterns'
import 'katex/dist/katex.min.css'
import { post } from './sync'
import { initialHistorySize } from './history.mjs'
import { copyContent } from './message-copy'
import { messageParts } from './message-parts.mjs'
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
function DeferredDetails({ className, summary, children }) {
  const [opened, setOpened] = useState(false)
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
const toolStatus = { completed: '已完成', running: '运行中', error: '失败', pending: '等待中' }
function Part({ part, user, navigate, turn, complete, last }) {
  if (part.type === 'text' && part.text)
    return <ChatText text={part.text} user={user} turn={turn} preview={!user && complete} />
  if (part.type === 'reasoning' && !user) {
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
    const title = [part.tool, s.title || s.input?.command || s.input?.filePath]
      .filter(Boolean)
      .join('  ')
    return (
      <>
        <DeferredDetails
          className="tool"
          summary={
            <>
              {s.status === 'running' ? (
                <LoaderCircle size={14} className="spin" />
              ) : (
                <Terminal size={15} />
              )}
              <span title={title}>{title}</span>
              <small className={s.status === 'error' ? 'error' : undefined}>
                {toolStatus[s.status] || s.status}
              </small>
            </>
          }
        >
          {sub && (
            <button onClick={() => navigate(sub)}>
              打开子会话 <ChevronRight size={13} />
            </button>
          )}
          <ToolBlock label="复制工具输入" value={s.input} json />
          {(s.output || s.error) && (
            <ToolBlock
              label={s.error ? '复制工具错误' : '复制工具输出'}
              value={s.error || s.output}
            />
          )}
        </DeferredDetails>
        {Array.isArray(s.attachments) &&
          s.attachments.map((file, i) =>
            file?.url || file?.source?.path ? (
              <ChatAttachment key={file.id || i} part={file} turn={turn} />
            ) : null,
          )}
      </>
    )
  }
  return null
}
function Message({
  m,
  parts,
  complete,
  action,
  edit,
  navigate,
  manage,
  messageButton,
  messageContext,
}) {
  const user = m.role === 'user'
  const record = user && readRecord(parts)
  const visible = useMemo(() => messageParts(parts, user, complete), [parts, user, complete])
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
    <article
      aria-label={author}
      onContextMenu={(e) => messageContext?.(e, m)}
      className={user ? 'user' : 'assistant'}
    >
      {record ? (
        <ConsultationRecord {...record} />
      ) : (
        visible.map((p, i) => (
          <Part
            key={p.id || i}
            part={p}
            user={user}
            navigate={navigate}
            turn={m.id}
            complete={complete}
            last={i === visible.length - 1}
          />
        ))
      )}
      {m.error && (
        <p className="row error">
          <CircleAlert size={15} />
          {m.error.data?.message || m.error.name}
        </p>
      )}
      <footer className="row messageActions">
        {!user && copy}
        {user && !record && (
          <>
            <Icon title="编辑并重新发送" icon={Pencil} onClick={() => edit(text, parts)} />
            <Icon title="重试此消息" icon={RotateCcw} onClick={() => edit(text, parts, true)} />
          </>
        )}
        <Icon title="从此处分叉" icon={GitFork} onClick={() => action('fork', m.id)} />
        {user && <Icon title="撤销至此消息" icon={Undo2} onClick={() => action('revert', m.id)} />}
        {messageButton?.(m)}
        <Icon
          title="管理消息"
          icon={Ellipsis}
          onClick={() => manage({ action: '修改消息片段', messageID: m.id, parts })}
        />
        {user && copy}
        <span>
          {!user && author}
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
    </article>
  )
}

const nearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 90

export function Transcript({ d, session, openFile, directory, online, onMention, ...actions }) {
  const id = session?.id
  const rows = messagesBefore(d.message[id] || [], session?.revert?.messageID)
  const ref = useRef(),
    sticky = useRef(true)
  const [limit, setLimit] = useState(initialHistorySize)
  useLayoutEffect(() => {
    const el = ref.current
    const observer = new ResizeObserver(() => {
      if (sticky.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el.querySelector('.page'))
    observer.observe(el)
    return () => observer.disconnect()
  }, [id])
  useLayoutEffect(() => {
    const el = ref.current
    if (sticky.current && el) el.scrollTop = el.scrollHeight
  })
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
        sticky.current = nearBottom(e.currentTarget)
      }}
    >
      <ChatFiles key={id} {...{ directory, online, openFile, onMention }}>
        <div className="page">
          {rows.length > limit && (
            <button
              className="more"
              onClick={() => {
                const el = ref.current,
                  old = el.scrollHeight
                setLimit((n) => n + 100)
                requestAnimationFrame(() => {
                  el.scrollTop += el.scrollHeight - old
                })
              }}
            >
              展开更早的消息
            </button>
          )}
          {!rows.length && (
            <div className="empty">{id && !d.loaded[id] ? '正在读取会话…' : '新会话'}</div>
          )}
          {rows.slice(-limit).map((m) => (
            <Message
              key={m.id}
              m={m}
              parts={d.part[m.id] || []}
              complete={!!m.time?.completed || !!m.error || d.session_status[id]?.type === 'idle'}
              {...actions}
            />
          ))}
        </div>
      </ChatFiles>
    </div>
  )
}
export function Approval({ item, api, report, reconcile, renderAction, directory, attempts }) {
  const [sending, setBusy] = useState(false),
    [answers, setAnswers] = useState({}),
    [other, setOther] = useState({})
  const ask = !!item.questions
  const key = lockManager.keyOf(directory, item)
  const lock = attempts.get(key)
  const busy = sending || (!ask && (lock?.posting || lock?.done))
  const command = item.metadata?.command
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
          <pre>
            {[command, ...getVisiblePermissionPatterns(item.patterns || [], command)]
              .filter(Boolean)
              .join('\n') || JSON.stringify(item.metadata, null, 2)}
          </pre>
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
