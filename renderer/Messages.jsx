import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import runner from './approval-runner.cjs'
import { memo, useLayoutEffect, useRef, useState, useMemo } from 'react'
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
import { renderMarkdownSync } from '@/components/chat/markdown/markdownCore'
import { messagesBefore } from '@/sync/message-ordering'
import { getVisiblePermissionPatterns } from '@/components/chat/permissionCardPatterns'
import hljs from 'highlight.js/lib/common'
import 'katex/dist/katex.min.css'
import { post } from './sync'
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
const Markdown = memo(function Markdown({ text }) {
  const html = useMemo(() => {
    const template = document.createElement('template')
    template.innerHTML = renderMarkdownSync(text, 'label')
    const root = template.content
    root
      .querySelectorAll('img,video,iframe,audio,source,object,embed,link,form,style')
      .forEach((el) => el.remove())
    root.querySelectorAll('[href],[src],[srcset]').forEach((el) => {
      const href = el.getAttribute('href')
      if (
        el.tagName === 'A' &&
        href &&
        !/^(?:#|\/\/|[a-z][\w+.-]*:)/i.test(href.replace(/^file:\/\/\//i, '/'))
      ) {
        try {
          const [path, hash] = href.replace(/^file:\/\/\//i, '/').split('#')
          const button = document.createElement('button')
          button.className = 'file-link'
          button.dataset.path = decodeURIComponent(path)
          button.dataset.line = hash?.match(/^L?(\d+)/)?.[1] || ''
          button.textContent = el.textContent
          el.replaceWith(button)
        } catch {}
      }
      el.removeAttribute('href')
      el.removeAttribute('src')
      el.removeAttribute('srcset')
      el.removeAttribute('target')
    })
    root.querySelectorAll('pre code').forEach((el) => {
      const lang = el.className.match(/language-([\w+-]+)/)?.[1]
      if (lang && hljs.getLanguage(lang) && el.textContent.length < 80000)
        el.innerHTML = hljs.highlight(el.textContent, {
          language: lang,
          ignoreIllegals: true,
        }).value
      const btn = document.createElement('button')
      btn.className = 'copyCode'
      btn.textContent = '复制'
      el.parentNode.prepend(btn)
    })
    return template.innerHTML
  }, [text])
  return (
    <div
      className="markdown"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const btn = e.target.closest('.copyCode')
        if (btn)
          navigator.clipboard
            .writeText(btn.parentNode.querySelector('code').textContent)
            .then(() => {
              btn.textContent = '已复制'
              setTimeout(() => (btn.textContent = '复制'), 1400)
            })
            .catch(() => (btn.textContent = '无法复制'))
      }}
    />
  )
})
function Part({ part, user, navigate }) {
  if (part.type === 'text' && !part.ignored && !part.synthetic)
    return user ? <div className="userText">{part.text}</div> : <Markdown text={part.text || ''} />
  if (part.type === 'reasoning' && part.text)
    return (
      <details>
        <summary>思考过程</summary>
        <Markdown text={part.text} />
      </details>
    )
  if (part.type === 'file') return <span className="fileLabel">{part.filename || part.mime}</span>
  if (part.type === 'agent') return <span className="fileLabel">@{part.name}</span>
  if (part.type === 'compaction') return <small>已压缩上下文</small>
  if (part.type === 'tool') {
    const s = part.state || {},
      sub = s.metadata?.sessionId || s.metadata?.sessionID
    return (
      <details className="tool">
        <summary>
          <Terminal size={14} />
          <span>
            {part.tool}　{s.title || s.input?.command || s.input?.filePath || ''}
          </span>
          <small>
            {{ completed: '完成', running: '运行中', error: '失败', pending: '等待' }[s.status] ||
              s.status}
          </small>
        </summary>
        {sub && (
          <button onClick={() => navigate(sub)}>
            打开子会话 <ChevronRight size={13} />
          </button>
        )}
        <pre>{JSON.stringify(s.input, null, 2)}</pre>
        {(s.output || s.error) && <pre>{String(s.error || s.output)}</pre>}
      </details>
    )
  }
  return null
}
export function Transcript({ d, session, action, edit, navigate, manage, openFile }) {
  const id = session?.id
  const rows = messagesBefore(d.message[id] || [], session?.revert?.messageID)
  const ref = useRef(),
    sticky = useRef(true)
  const [limit, setLimit] = useState(75)
  const [copied, setCopied] = useState('')
  useLayoutEffect(() => {
    sticky.current = true
    setLimit(75)
  }, [id])
  useLayoutEffect(() => {
    const el = ref.current
    if (sticky.current && el) el.scrollTop = el.scrollHeight
  })
  return (
    <div
      className="transcript"
      onClick={(e) => {
        const file = e.target.closest('button.file-link')?.dataset
        if (file?.path) openFile({ path: file.path, line: Number(file.line) })
      }}
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        sticky.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
      }}
    >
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
          const text = parts
            .filter((p) => p.type === 'text' && !p.synthetic)
            .map((p) => p.text)
            .join('\n')
          return (
            <article key={m.id} className={user ? 'user' : 'assistant'}>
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
                  {user && (
                    <Icon title="编辑并重新发送" icon={Pencil} onClick={() => edit(text, parts)} />
                  )}
                  {user && (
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
              {parts.map((p, i) => (
                <Part key={p.id || i} part={p} user={user} navigate={navigate} />
              ))}
              {m.error && <p className="error">{m.error.data?.message || m.error.name}</p>}
            </article>
          )
        })}
      </div>
    </div>
  )
}
export function Approval({ item, api, report, reconcile, onRule, directory, attempts }) {
  const [sending, setBusy] = useState(false),
    [answers, setAnswers] = useState({}),
    [other, setOther] = useState({})
  const ask = !!item.questions
  const key = runner.keyOf(directory, item)
  const lock = attempts.get(key)
  const busy = sending || (!ask && (lock?.posting || lock?.done))
  const command = item.metadata?.command
  const submit = async (mode) => {
    if (!ask && !runner.claimManual(attempts, key)) return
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
        {!ask &&
          onRule &&
          (item.permission === 'external_directory' ||
            (['bash', 'shell'].includes(item.permission) && item.metadata?.command)) && (
            <Button variant="ghost" size="sm" onClick={onRule} disabled={busy}>
              添加快速规则
            </Button>
          )}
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
