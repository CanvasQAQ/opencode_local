import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import lockManager from './permission-lock.cjs'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import {
  Ellipsis,
  GitFork,
  Clipboard,
  RotateCcw,
  Undo2,
  Pencil,
  Check,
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
import { copyFragment } from './message-copy'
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
    <details
      className={className}
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true)
      }}
    >
      <summary>{summary}</summary>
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
const toolStatus = { completed: '完成', running: '运行中', error: '失败', pending: '等待' }
function Part({ part, user, navigate, turn, complete }) {
  if (part.type === 'text' && !part.ignored && !part.synthetic)
    return <ChatText text={part.text || ''} user={user} turn={turn} preview={!user && complete} />
  if (part.type === 'reasoning' && part.text)
    return (
      <DeferredDetails summary="思考过程">
        <ChatText text={part.text} turn={turn} />
      </DeferredDetails>
    )
  if (part.type === 'file') return <ChatAttachment part={part} turn={turn} />
  if (part.type === 'agent') return <span className="fileLabel">@{part.name}</span>
  if (part.type === 'compaction') return <small>已压缩上下文</small>
  if (part.type === 'tool') {
    const s = part.state || {},
      sub = s.metadata?.sessionId || s.metadata?.sessionID
    return (
      <>
        <DeferredDetails
          className="tool"
          summary={
            <>
              <Terminal size={14} />
              <span>
                {part.tool}　{s.title || s.input?.command || s.input?.filePath || ''}
              </span>
              <small>{toolStatus[s.status] || s.status}</small>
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
export function Transcript({
  d,
  session,
  action,
  edit,
  navigate,
  manage,
  openFile,
  directory,
  online,
  onMention,
  messageButton,
  messageContext,
}) {
  const id = session?.id
  const rows = messagesBefore(d.message[id] || [], session?.revert?.messageID)
  const ref = useRef(),
    sticky = useRef(true)
  const [limit, setLimit] = useState(initialHistorySize)
  const [copied, setCopied] = useState('')
  useLayoutEffect(() => {
    const el = ref.current
    const observer = new ResizeObserver(() => {
      if (sticky.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el.querySelector('.page'))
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
        if (copy) return copyFragment(copy)
      }}
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        sticky.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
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
          {rows.slice(-limit).map((m) => {
            const parts = d.part[m.id] || [],
              user = m.role === 'user'
            const record = user && readRecord(parts)
            const text = record
              ? record.rounds.map(({ question, answer }) => question + '\n' + answer).join('\n\n')
              : parts
                  .filter((p) => p.type === 'text' && !p.synthetic)
                  .map((p) => p.text)
                  .join('\n')
            return (
              <article
                key={m.id}
                onContextMenu={(e) => messageContext?.(e, m)}
                className={user ? 'user' : 'assistant'}
              >
                <header>
                  {user ? '你' : m.agent || 'OpenCode'}
                  <time>
                    {m.time?.created
                      ? new Date(m.time.created).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : ''}
                  </time>
                  <div className="row messageActions">
                    {messageButton?.(m)}
                    <Icon
                      title="管理消息"
                      icon={Ellipsis}
                      onClick={() => manage({ action: '修改消息片段', messageID: m.id, parts })}
                    />
                    {text && (
                      <Icon
                        title="复制消息"
                        icon={copied === m.id ? Check : Clipboard}
                        onClick={() =>
                          navigator.clipboard
                            .writeText(text)
                            .then(() => {
                              setCopied(m.id)
                              setTimeout(() => setCopied(''), 1200)
                            })
                            .catch(() => {})
                        }
                      />
                    )}
                    {user && !record && (
                      <Icon
                        title="编辑并重新发送"
                        icon={Pencil}
                        onClick={() => edit(text, parts)}
                      />
                    )}
                    {user && !record && (
                      <Icon
                        title="重试此消息"
                        icon={RotateCcw}
                        onClick={() => edit(text, parts, true)}
                      />
                    )}
                    <Icon title="从此处分叉" icon={GitFork} onClick={() => action('fork', m.id)} />
                    {user && (
                      <Icon
                        title="撤销至此消息"
                        icon={Undo2}
                        onClick={() => action('revert', m.id)}
                      />
                    )}
                  </div>
                </header>
                {record ? (
                  <ConsultationRecord {...record} />
                ) : (
                  parts.map((p, i) => (
                    <Part
                      key={p.id || i}
                      part={p}
                      user={user}
                      navigate={navigate}
                      turn={m.id}
                      complete={!!m.time?.completed || d.session_status[id]?.type === 'idle'}
                    />
                  ))
                )}
                {m.error && <p className="error">{m.error.data?.message || m.error.name}</p>}
              </article>
            )
          })}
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
        <ShieldCheck size={16} />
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
                  <small>{o.description}</small>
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
