import Usage from './Usage'
import { CliChoices, CliUsage } from './CliControls'
import { Button } from '@/components/ui/button'
import { useEffect, useRef, useState, useLayoutEffect } from 'react'
import {
  Bot,
  AtSign,
  MessageSquare,
  File,
  ArrowUp,
  Paperclip,
  Square,
  X,
  Clock3,
  LoaderCircle,
} from 'lucide-react'
import ModelPicker from './ModelPicker'
import { ConsultationPicker, ConsultationStatus } from './Consultation'
import Select from './Select'
import { mentionServerQuery, rankFileMentionResults } from '@/components/chat/fileMentionResults'
import { toServerFileUrl } from '@/components/chat/composer/attachments/filePaths'
import { buildUserMessageHistorySnapshot } from '@/sync/user-message-history'
import { matchesSession, mentionAt } from './sessions.mjs'
import { readRecord } from './consultation-api.mjs'
import { Icon } from './Messages'
import { defaultsFor, leaf } from './sync'

const readFile = (f) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      resolve({
        type: 'file',
        filename: f.name,
        mime: f.type || 'application/octet-stream',
        url: reader.result,
      })
    reader.onerror = () => reject(Error('无法读取所选附件'))
    reader.readAsDataURL(f)
  })
export default function Composer({
  api,
  d,
  sessionID,
  draft,
  directory,
  online,
  submit,
  stop,
  busy,
  sending,
  stopping,
  report,
  update,
  saveDraft,
  flushDrafts,
  handle,
  compact,
  permissionControl,
  consultation,
  engine,
  refreshModels,
}) {
  const input = useRef(),
    picker = useRef(),
    modelTrigger = useRef(),
    suggestions = useRef(),
    [caret, setCaret] = useState(0),
    [lookup, setLookup] = useState(null),
    [fileLimit, extend] = useState(50),
    [cursor, setCursor] = useState(0),
    [dismissed, dismiss] = useState(false)

  const { text, files, model, variant, agent, queue } = draft
  const hasContent = !!text.trim() || files.length > 0
  const locked = !online || sending || stopping
  const starting =
    sending &&
    d.awaitingStatus?.has(sessionID) &&
    !['busy', 'retry'].includes(d.session_status[sessionID]?.type)
  const sendLabel = busy && !engine ? '追加指示' : '发送'
  const hasDefaults =
    !sessionID || d.coverage.has(sessionID) || d.message[sessionID]?.some((m) => m.role === 'user')
  useEffect(() => {
    if (!d.configReady || !hasDefaults) return
    const defaults = defaultsFor(d, sessionID, draft.agent)
    let changed = false
    for (const key of ['agent', 'model']) {
      if (!draft[key] && defaults[key]) {
        draft[key] = defaults[key]
        changed = true
      }
    }
    if (changed) update()
  }, [d.configReady, hasDefaults, d.agent, d.models, d.defaults, sessionID, draft])
  const selected = d.models?.find((m) => m.key === model)
  const set = (delta) => {
    Object.assign(draft, delta)
    if ('text' in delta) saveDraft(sessionID, draft.text)
    update()
  }
  const at = !dismissed && mentionAt(text, caret)
  const term = at ? at.query : null
  const slash = !dismissed && text.match(/^\/([^\s]*)$/)
  const sessions =
    at && !engine
      ? d.session
          .filter((s) => s.id !== sessionID && !s.time?.archived && matchesSession(s, term))
          .sort(
            (a, b) =>
              Number(!!a.parentID) - Number(!!b.parentID) || b.time.updated - a.time.updated,
          )
          .slice(0, 8)
      : []
  const result = lookup?.term === term && lookup?.limit === fileLimit ? lookup : null
  function commands() {
    if (engine) {
      const modes = engine.modes
        .filter((m) => d.catalog?.modes !== false || m.value === 'agent')
        .map((m) => ({ name: m.value, description: '切换到 ' + m.label + ' 模式', mode: m.value }))
      return [...modes, { name: 'models', description: '选择模型', models: true }]
    }
    return [
      ...d.commands,
      ...d.skills
        .filter((s) => !d.commands.some((c) => c.name === s.name))
        .map((s) => ({ ...s, skill: true })),
    ]
  }
  const menu = at
    ? [...sessions, ...(result?.rows || [])]
    : slash
      ? commands().filter((c) => c.name.toLowerCase().includes(slash[1].toLowerCase()))
      : []
  const active = cursor < menu.length ? cursor : 0
  function replace(value, range) {
    const el = input.current
    const start = range?.start ?? el.selectionStart
    const end = range?.end ?? el.selectionEnd
    const next = start + value.length
    set({ text: text.slice(0, start) + value + text.slice(end) })
    setCaret(next)
    dismiss(true)
    el.focus()
    requestAnimationFrame(() => {
      if (el === input.current && document.activeElement === el) el.setSelectionRange(next, next)
    })
  }
  function pickPath() {
    const end = input.current.selectionEnd
    if (!mentionAt(text, end))
      replace(/[\w@＠]$/.test(text.slice(0, end)) ? ' @' : '@', { start: end, end })
    else input.current.focus()
    setCursor(0)
    dismiss(false)
  }
  function insertID(id, range) {
    const end = input.current.selectionEnd
    range ??= { start: end, end }
    const before = text.slice(0, range.start)
    const space = /^[\s，。！？；：、,.!?]/.test(text.slice(range.end)) ? '' : ' '
    replace((/[\w-]$/.test(before) ? ' ' : '') + id + space, range)
  }
  const mention = (path, selection) => {
    const cleanText = at ? text.slice(0, at.start) + text.slice(at.end) : text
    if (selection) {
      set({
        text: cleanText + '\n' + path + '\n```\n' + selection + '\n```\n',
      })
    } else if (engine) {
      replace(path + ' ', at || undefined)
    } else {
      const url = toServerFileUrl(
        path.startsWith('/') ? path : (directory === '/' ? '' : directory) + '/' + path,
      )
      const file = {
        type: 'file',
        filename: path,
        mime: path.endsWith('/') ? 'application/x-directory' : 'text/plain',
        url,
      }
      set({
        files: files.some((f) => f.url === url) ? files : [...files, file],
      })
      if (at) replace('', at)
    }
    input.current?.focus()
  }
  function insertText(value) {
    const end = input.current.selectionEnd
    replace(value, { start: end, end })
  }
  handle.current = { mention, insertID, insertText, focus: () => input.current?.focus() }
  useEffect(() => {
    setCursor(0)
    extend(50)
  }, [term, sessionID])
  useEffect(() => {
    if (term === null || !online) return
    const controller = new AbortController()
    const { signal } = controller
    const timeout = setTimeout(async () => {
      const absolute = /^(?:\/|\.\.\/)/.test(term)
      let rows = [],
        more = false,
        error = ''
      try {
        if (!term) {
          const files = await api('/file?path=.', { signal })
          rows = files.map((f) => ({ relativePath: f.name + (f.type === 'directory' ? '/' : '') }))
        } else {
          const names = await api(
            '/find/file?limit=' +
              fileLimit +
              '&query=' +
              encodeURIComponent(mentionServerQuery(term)),
            { signal },
          )
          rows = rankFileMentionResults(
            names.map((relativePath) => ({
              relativePath,
              name: leaf(relativePath),
            })),
            [],
            term,
            names.length,
          )
          more = names.length === fileLimit
        }
      } catch {
        error = '文件查找失败'
      }
      if (absolute && !rows.some((r) => r.relativePath === term))
        rows.unshift({ relativePath: term })
      if (!signal.aborted) setLookup({ term, limit: fileLimit, rows, more, error })
    }, 120)
    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }, [term, api, online, fileLimit])
  useLayoutEffect(() => {
    suggestions.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }, [active, term, menu.length])
  useLayoutEffect(() => {
    const el = input.current
    el.style.height = 'auto'
    el.style.height = Math.min(190, Math.max(64, el.scrollHeight + 2)) + 'px'
  }, [text])
  useEffect(() => {
    input.current.focus()
    dismiss(true)
  }, [sessionID])
  function choose(row) {
    if (at && row.id) insertID(row.id, at)
    else if (at) mention(row.relativePath)
    else if (engine && row.models) {
      set({ text: '' })
      modelTrigger.current?.showModels()
      return
    } else if (engine && row.mode) set({ text: '', agent: row.mode })
    else if (row.skill) set({ text: '使用技能 ' + row.name + ' ' })
    else set({ text: '/' + row.name + ' ' })
    input.current.focus()
  }
  function key(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') return dismiss(true)
    const enqueue = e.key === 'Enter' && e.altKey
    if (
      menu.length &&
      ['ArrowDown', 'ArrowUp', 'Tab', 'Enter'].includes(e.key) &&
      !e.shiftKey &&
      !enqueue
    ) {
      e.preventDefault()
      if (e.key === 'Tab' || e.key === 'Enter') choose(menu[active])
      else setCursor((active + (e.key === 'ArrowDown' ? 1 : -1) + menu.length) % menu.length)
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (at && !result && online) return
      if (!locked && !e.repeat) submit({ enqueue })
    } else if (e.key === 'ArrowUp' && !text && sessionID) {
      const { records } = buildUserMessageHistorySnapshot(d, sessionID)
      const last = records.findLast(
        ({ parts }) => !readRecord(parts) && parts.some((p) => p.type === 'text' && p.text),
      )
      const previous = last?.parts.find((p) => p.type === 'text' && p.text)
      if (previous) {
        e.preventDefault()
        set({ text: previous.text })
      }
    }
  }
  async function attach(list) {
    try {
      if (!list.length) return
      const added = await Promise.all(list.map(readFile))
      set({ files: [...draft.files, ...added] })
    } catch (e) {
      report(e.message)
    }
  }
  return (
    <div className="composer">
      {consultation?.run && (
        <ConsultationStatus key={sessionID} consultation={consultation} online={online && d.live} />
      )}
      {queue.length > 0 && (
        <div className="queued" role="group" aria-label="消息队列">
          {draft.paused && (
            <button
              className="resumeQueue"
              disabled={
                locked || (engine ? busy : !d.live || d.session_status[sessionID]?.type === 'retry')
              }
              onClick={() => (engine ? submit({ resumeQueue: true }) : set({ paused: false }))}
            >
              继续发送队列
            </button>
          )}
          <div className="queueItems">
            {queue.map((item, i) => (
              <div className="row waiting" key={i}>
                <Clock3 size={13} />
                <span
                  title={
                    engine
                      ? [item.agent || 'Agent', item.model, item.text].filter(Boolean).join(' · ')
                      : item.text
                  }
                >
                  {item.text || '附件'}
                </span>
                <Icon
                  title="移出队列"
                  icon={X}
                  onClick={() => {
                    const rest = queue.filter((x) => x !== item)
                    set({ queue: rest, paused: rest.length > 0 && draft.paused })
                  }}
                />
              </div>
            ))}
          </div>
        </div>
      )}
      {(menu.length > 0 || at) && (
        <div
          className="suggestions"
          ref={suggestions}
          id="composer-suggestions"
          role="group"
          aria-label={at ? (engine ? '引用文件' : '引用会话或文件') : '命令'}
        >
          {menu.map((row, i) => {
            const Glyph = !at ? null : row.id ? (row.parentID ? Bot : MessageSquare) : File
            const label = at
              ? row.id
                ? row.title || '未命名会话'
                : row.relativePath
              : (row.skill ? '技能 ' : '/') + row.name
            return (
              <button
                key={i}
                type="button"
                id={'suggestion-' + i}
                className={i === active ? 'selected' : ''}
                title={row.id || label}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(row)}
              >
                {Glyph && <Glyph size={14} />}
                <span>{label}</span>
                {row.id ? <small>{row.id}</small> : <small>{row.description}</small>}
              </button>
            )
          })}
          {at && result?.more && (
            <button onMouseDown={(e) => e.preventDefault()} onClick={() => extend((n) => n * 2)}>
              加载更多文件
            </button>
          )}
          {at && (!menu.length || result?.error) && (
            <small role="status">
              {!online
                ? '连接后可查找文件'
                : !result
                  ? '正在查找…'
                  : result.error || (engine ? '无匹配文件' : '无匹配会话或文件')}
            </small>
          )}
        </div>
      )}
      {files.length > 0 && (
        <div className="chips">
          {files.map((f, i) => (
            <button
              key={i}
              title={f.filename + ' · 移除'}
              onClick={() => set({ files: files.filter((_, index) => i !== index) })}
            >
              {f.filename}
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      <textarea
        aria-label="消息"
        spellCheck={false}
        autoCorrect="off"
        ref={input}
        aria-autocomplete="list"
        aria-controls={at || menu.length ? 'composer-suggestions' : undefined}
        aria-activedescendant={menu.length ? 'suggestion-' + active : undefined}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onBlur={() => {
          flushDrafts()
          dismiss(true)
        }}
        value={text}
        onChange={(e) => {
          setCaret(e.target.selectionStart)
          dismiss(false)
          setCursor(0)
          set({ text: e.target.value })
        }}
        onKeyDown={key}
        placeholder={
          !api.route
            ? '可以先写草稿，连接后再发送'
            : engine
              ? busy
                ? '输入后续消息，回车加入队列'
                : '输入消息，@ 引用文件，/ 查看命令'
              : '输入消息，@ 引用会话或文件，/ 查看命令'
        }
        onPaste={(e) => {
          const items = [...e.clipboardData.files]
          if (items.length) {
            e.preventDefault()
            if (engine) return report(engine.label + ' 暂不支持附件')
            attach(items)
          }
        }}
      />
      <div className="row toolbar">
        {!engine && (
          <input
            type="file"
            multiple
            hidden
            ref={picker}
            onChange={(e) => {
              attach([...e.target.files])
              e.target.value = ''
            }}
          />
        )}
        <div className="row toolbarChoices">
          {engine ? (
            <Icon
              title="引用项目文件 · @"
              aria-label="引用项目文件"
              icon={AtSign}
              onMouseDown={(e) => e.preventDefault()}
              onClick={pickPath}
            />
          ) : (
            <Icon title="添加附件" icon={Paperclip} onClick={() => picker.current.click()} />
          )}
          {consultation && (
            <ConsultationPicker
              key={sessionID + ':' + consultation.enabled}
              {...{ d, sessionID, consultation }}
              focus={() => input.current?.focus()}
            />
          )}
          {engine && (
            <CliChoices
              key={sessionID}
              engine={engine}
              catalog={d.catalog}
              modelTrigger={modelTrigger}
              draft={draft}
              change={set}
              focus={() => input.current?.focus()}
              refresh={refreshModels}
            />
          )}
          {!engine && (d.configReady || api.route) && (
            <>
              <Select
                label="Agent"
                value={agent}
                options={d.agent.map((a) => a.name)}
                placeholder={
                  !d.configReady ? '加载 Agent…' : agent ? '原 Agent 不可用' : '选择 Agent'
                }
                searchable={d.agent.length > 10}
                onChange={(agent) => set({ agent })}
              />
              <ModelPicker
                key={'picker-' + sessionID}
                models={d.models}
                ready={d.configReady}
                {...{ selected, model, variant }}
                change={set}
                focus={() => input.current?.focus()}
              />
            </>
          )}
        </div>
        <div className="row toolbarActions">
          {permissionControl}
          {engine && (
            <CliUsage
              key={sessionID}
              engine={engine}
              info={d.message[sessionID]?.findLast((row) => row.cli)?.cli}
            />
          )}
          {!engine && (
            <Usage
              key={sessionID}
              {...{ d, sessionID, selected, compact }}
              disabled={!online || busy || sending || !sessionID}
            />
          )}
          {(busy || queue.length > 0) && hasContent && !stopping && (
            <Icon
              icon={Clock3}
              title={engine && busy ? '加入队列 · Enter' : '加入队列 · Alt+Enter'}
              aria-label="加入队列"
              aria-keyshortcuts={engine && busy ? 'Enter Alt+Enter' : 'Alt+Enter'}
              disabled={locked}
              onClick={() => {
                submit({ enqueue: true })
                input.current.focus()
              }}
            />
          )}
          {(!busy || (!engine && hasContent && !stopping)) && (
            <Button
              size="icon"
              className="send"
              disabled={locked || !hasContent}
              title={online ? sendLabel + ' · Enter' : '连接并同步会话后可发送'}
              aria-label={sendLabel}
              aria-keyshortcuts="Enter"
              onClick={() => {
                submit()
                input.current.focus()
              }}
            >
              {sending ? <LoaderCircle size={17} className="spin" /> : <ArrowUp size={18} />}
            </Button>
          )}
          {busy && (
            <Button
              size="icon"
              variant="neutral"
              className="send stop"
              title="停止生成"
              aria-label="停止生成"
              disabled={!online || stopping || starting}
              onClick={stop}
            >
              {stopping ? <LoaderCircle className="spin" /> : <Square fill="currentColor" />}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
