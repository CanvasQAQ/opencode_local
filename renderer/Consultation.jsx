import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Bot, ChevronRight, MessagesSquare, MessageSquare, Search, X } from 'lucide-react'
import { matchesSession } from './sessions.mjs'
import './consultation.css'

const titleOf = (session) => session.title || '未命名会话'

function SessionChoices({ d, sessionID, choose }) {
  const [query, search] = useState('')
  // Keep targets stationary under the pointer while a busy session updates.
  const [order] = useState(() =>
    d.session
      .filter((s) => s.id !== sessionID && !s.time?.archived)
      .sort((a, b) => (b.time?.updated || 0) - (a.time?.updated || 0))
      .map((s) => s.id),
  )
  const sessions = new Map(d.session.map((s) => [s.id, s]))
  const counts = new Map()
  const rows = []
  for (const id of order) {
    const s = sessions.get(id)
    if (!s || s.time?.archived) continue
    counts.set(titleOf(s), (counts.get(titleOf(s)) || 0) + 1)
    if (matchesSession(s, query)) rows.push(s)
  }

  function navigate(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      choose()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const controls = [...e.currentTarget.querySelectorAll('input, .consultChoices button')]
      const next = controls.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)
      controls[(next + controls.length) % controls.length].focus()
    } else if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault()
      if (rows.length === 1 && !e.repeat) choose(rows[0].id)
    }
  }

  return (
    <div onKeyDown={navigate}>
      <div className="row consultHeading">
        <strong>让当前 Agent 向哪个会话提问？</strong>
        <button type="button" className="icon" aria-label="关闭会话选择" onClick={() => choose()}>
          <X size={15} />
        </button>
      </div>
      <label className="row consultSearch">
        <Search size={15} aria-hidden="true" />
        <input
          autoFocus
          aria-label="搜索本项目会话"
          placeholder="搜索会话标题或 ID"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <div className="consultChoices">
        {!rows.length && (
          <div role="status">{query.trim() ? '没有匹配的会话' : '暂无其他会话'}</div>
        )}
        {rows.map((s) => {
          const title = titleOf(s)
          const busy =
            d.awaitingStatus.has(s.id) || ['busy', 'retry'].includes(d.session_status[s.id]?.type)
          const waiting = d.permission[s.id]?.length || d.question[s.id]?.length
          const state = waiting ? '待处理' : busy ? '运行中' : ''
          const parent = s.parentID && sessions.get(s.parentID)
          const subtitle =
            counts.get(title) > 1 ||
            !s.title ||
            (query.trim() && matchesSession({ id: s.id }, query))
              ? s.id
              : parent && titleOf(parent)
          const Glyph = s.parentID ? Bot : MessageSquare
          return (
            <button
              key={s.id}
              type="button"
              title={title + '\n' + s.id}
              aria-label={'询问' + title}
              aria-description={[s.parentID && '子会话', state, s.id].filter(Boolean).join('，')}
              onClick={() => choose(s.id)}
            >
              <Glyph size={15} aria-hidden="true" />
              <span>
                {title}
                {subtitle && <small>{subtitle}</small>}
              </span>
              {state && <small>{state}</small>}
              <span className="consultAction">询问</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function ConsultationPicker({ d, sessionID, consultation, focus }) {
  const id = useId()
  const popup = useRef()
  const [open, setOpen] = useState(false)
  const { enabled, start } = consultation
  function choose(targetID) {
    popup.current.hidePopover()
    if (!targetID || !enabled) return
    focus()
    start(targetID)
  }
  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        className="icon consultTrigger"
        aria-disabled={!enabled}
        aria-label="询问其他会话"
        aria-description={!sessionID ? '请先发送任务，再询问其他会话' : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={enabled ? id : undefined}
        popoverTarget={enabled ? id : undefined}
        interestfor={open ? undefined : id + '-hint'}
      >
        <MessagesSquare size={16} aria-hidden="true" />
      </Button>
      {!open && (
        <span id={id + '-hint'} role="tooltip" popover="hint" className="consultHint">
          询问其他会话
        </span>
      )}
      {enabled && (
        <section
          role="dialog"
          aria-label="选择要询问的会话"
          id={id}
          ref={popup}
          className="consultPopup"
          popover="auto"
          onToggle={(e) => setOpen(e.newState === 'open')}
        >
          {open && <SessionChoices {...{ d, sessionID, choose }} />}
        </section>
      )}
    </>
  )
}

export function ConsultationRecord({ title, rounds }) {
  return (
    <details className="consultRecord">
      <summary className="row">
        <MessagesSquare size={15} aria-hidden="true" />
        <span title={title}>{title || '未命名会话'}</span> · {rounds.length} 轮问答
        <ChevronRight size={14} className="disclosureArrow" aria-hidden="true" />
      </summary>
      <dl>
        {rounds.map(({ question, answer }, i) => (
          <div key={i}>
            <dt>{question}</dt>
            <dd>{answer}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

export function ConsultationStatus({ consultation, online }) {
  const { run, end, resume, retry, dismiss } = consultation
  const { target, rounds, phase, error, reason, retryable, canEnd } = run
  const title = titleOf(target)
  const asking = phase === 'planning' || phase === 'asking'
  const note = asking
    ? '正在' + (rounds.length ? '追问' : '询问') + '「' + title + '」…'
    : {
        paused: '已沟通 ' + rounds.length + ' 轮，是否继续？',
        ended: '正在结束询问…',
        waiting: '等待当前任务结束后发送答复',
        delivering: '正在发送答复…',
        done: reason || '询问已结束',
        error,
      }[phase]
  return (
    <div className="consultStatus" role="group" aria-label={'询问' + title}>
      {!!rounds.length && <ConsultationRecord {...{ title, rounds }} />}
      <div className="row consultProgress">
        <span
          role={phase === 'error' ? 'alert' : 'status'}
          className={phase === 'error' ? 'error' : asking ? 'consultAsking' : undefined}
          title={asking ? title + '\n' + target.id : undefined}
        >
          {note}
        </span>
        <div className="row">
          {phase === 'paused' && (
            <button type="button" disabled={!online} onClick={resume}>
              继续
            </button>
          )}
          {phase === 'error' && retryable && (
            <button type="button" disabled={!online} onClick={retry}>
              {run.retryLabel || '重试'}
            </button>
          )}
          {(asking || phase === 'paused' || canEnd) && (
            <button type="button" title="结束询问，保留已有答复" onClick={end}>
              结束
            </button>
          )}
          {phase === 'waiting' && (
            <button type="button" onClick={dismiss}>
              取消投递
            </button>
          )}
          {(phase === 'error' || phase === 'done') && (
            <button type="button" className="icon" aria-label="关闭询问状态" onClick={dismiss}>
              <X size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
