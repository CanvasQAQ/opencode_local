import { useEffect, useRef, useState, useLayoutEffect } from 'react'
import { ArrowUp, Paperclip, Square, X, Clock3, LoaderCircle } from 'lucide-react'
import { modelVariantNames } from '@/lib/modelVariants'
import { getModelDisplayName } from '@/lib/modelDisplay'
import { mentionServerQuery, rankFileMentionResults } from '@/components/chat/fileMentionResults'
import { toServerFileUrl } from '@/components/chat/composer/attachments/filePaths'
import { buildUserMessageHistorySnapshot } from '@/sync/user-message-history'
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
export function draftOf(drafts, key) {
  return (drafts[key] ??= {
    text: '',
    files: [],
    agent: '',
    model: '',
    variant: '',
    queue: [],
  })
}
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
  report,
  update,
  handle,
  compact,
}) {
  const input = useRef(),
    picker = useRef(),
    [hits, setHits] = useState([]),
    [fileLimit, extend] = useState(50),
    [moreFiles, more] = useState(false),
    [cursor, setCursor] = useState(0),
    [dismissed, dismiss] = useState(false)

  const { text, files, model, variant, agent, queue } = draft
  useEffect(() => {
    if (!d.configReady || (sessionID && !d.loaded[sessionID])) return
    const defaults = defaultsFor(d, sessionID, draft.agent)
    let changed = false
    for (const key of ['agent', 'model']) {
      if (!draft[key] && defaults[key]) {
        draft[key] = defaults[key]
        changed = true
      }
    }
    if (changed) update()
  }, [d.configReady, d.loaded[sessionID], d.agent, d.models, d.defaults, sessionID, draft])
  const selected = d.models.find((m) => m.key === model)
  const variants = modelVariantNames(selected)
  const set = (delta) => {
    Object.assign(draft, delta)
    update()
  }
  const at = text.match(/(?:^|\s)@([^\s@]*)$/)
  const slash = text.match(/^\/([^\s]*)$/)
  const menu = dismissed
    ? []
    : at
      ? hits
      : slash
        ? [
            ...d.commands,
            ...d.skills
              .filter((s) => !d.commands.some((c) => c.name === s.name))
              .map((s) => ({ ...s, skill: true })),
          ].filter((c) => c.name.toLowerCase().includes(slash[1].toLowerCase()))
        : []
  const mention = (path, selection) => {
    const cleanText = at ? text.slice(0, text.lastIndexOf('@')) : text
    if (selection) {
      set({
        text: cleanText + '\n' + path + '\n```\n' + selection + '\n```\n',
      })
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
        text: cleanText,
      })
    }
    input.current?.focus()
  }
  handle.current = { mention, focus: () => input.current?.focus() }
  useEffect(() => extend(50), [text])
  useEffect(() => {
    let valid = true
    setHits([])
    more(false)
    setCursor(0)
    if (at && online) {
      const timeout = setTimeout(async () => {
        try {
          const names = await api(
            '/find/file?limit=' +
              fileLimit +
              '&query=' +
              encodeURIComponent(mentionServerQuery(at[1])),
          )
          if (valid) {
            const rows = rankFileMentionResults(
              names.map((relativePath) => ({
                relativePath,
                name: leaf(relativePath),
              })),
              [],
              at[1],
              names.length,
            )
            if (/^(?:\/|\.\.\/)/.test(at[1]) && !rows.some((r) => r.relativePath === at[1]))
              rows.unshift({ relativePath: at[1] })
            setHits(rows)
            more(names.length === fileLimit)
          }
        } catch {
          if (valid && /^(?:\/|\.\.\/)/.test(at[1])) setHits([{ relativePath: at[1] }])
          else if (valid) report('未能查找项目文件')
        }
      }, 130)
      return () => {
        valid = false
        clearTimeout(timeout)
      }
    }
  }, [text, api, online, fileLimit])
  useLayoutEffect(() => {
    const el = input.current
    el.style.height = 'auto'
    el.style.height = Math.min(190, Math.max(64, el.scrollHeight + 2)) + 'px'
  }, [text])
  useEffect(() => {
    input.current.focus()
  }, [sessionID])
  function choose(row) {
    if (at) mention(row.relativePath)
    else if (row.skill) set({ text: '使用技能 ' + row.name + ' ' })
    else set({ text: '/' + row.name + ' ' })
    input.current.focus()
  }
  function key(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape') return dismiss(true)
    if (menu.length && ['ArrowDown', 'ArrowUp', 'Tab', 'Enter'].includes(e.key) && !e.shiftKey) {
      e.preventDefault()
      if (e.key === 'Tab' || e.key === 'Enter') choose(menu[cursor] || menu[0])
      else setCursor((cursor + (e.key === 'ArrowDown' ? 1 : -1) + menu.length) % menu.length)
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (online && !sending) submit()
    } else if (e.key === 'ArrowUp' && !text && sessionID) {
      const rows = buildUserMessageHistorySnapshot(d, sessionID).history
      if (rows.length) {
        e.preventDefault()
        set({ text: rows.at(-1).text })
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
  const tokens = d.message[sessionID]?.findLast((m) => m.role === 'assistant' && m.tokens)?.tokens
  const total =
    tokens &&
    (tokens.total ||
      ['input', 'output', 'reasoning'].reduce((n, k) => n + (tokens[k] || 0), 0) +
        (tokens.cache?.read || 0) +
        (tokens.cache?.write || 0))
  return (
    <div className="composer">
      {queue.map((item, i) => (
        <div className="row waiting" key={i}>
          <Clock3 size={13} />
          <span>{item.text || '附件'}</span>
          <Icon
            title="移出队列"
            icon={X}
            onClick={() => set({ queue: queue.filter((x) => x !== item) })}
          />
        </div>
      ))}
      {(menu.length > 0 || (at && moreFiles && !dismissed)) && (
        <div className="suggestions">
          {menu.map((row, i) => (
            <button
              key={i}
              className={i === cursor ? 'selected' : ''}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(row)}
            >
              {at ? row.relativePath : (row.skill ? '技能 ' : '/') + row.name}
              <small>{row.description}</small>
            </button>
          ))}
          {at && moreFiles && (
            <button onMouseDown={(e) => e.preventDefault()} onClick={() => extend((n) => n * 2)}>
              加载更多文件
            </button>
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
        value={text}
        onChange={(e) => {
          dismiss(false)
          setCursor(0)
          set({ text: e.target.value })
        }}
        onKeyDown={key}
        placeholder="输入消息，@ 引用文件，/ 查看命令"
        onPaste={(e) => {
          const items = [...e.clipboardData.files]
          if (items.length) {
            e.preventDefault()
            attach(items)
          }
        }}
      />
      <div className="row toolbar">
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
        <Icon title="添加附件" icon={Paperclip} onClick={() => picker.current.click()} />
        <select aria-label="Agent" value={agent} onChange={(e) => set({ agent: e.target.value })}>
          {!agent && (
            <option value="" disabled>
              {d.configReady ? '选择 Agent' : '加载 Agent…'}
            </option>
          )}
          {agent && !d.agent.some((a) => a.name === agent) && (
            <option value={agent} disabled>
              原 Agent 不可用
            </option>
          )}
          {d.agent.map((a) => (
            <option key={a.name}>{a.name}</option>
          ))}
        </select>
        <select
          aria-label="模型"
          value={model}
          onChange={(e) => set({ model: e.target.value, variant: '' })}
        >
          {!model && (
            <option value="" disabled>
              {d.configReady ? '选择模型' : '加载模型…'}
            </option>
          )}
          {model && !selected && (
            <option value={model} disabled>
              原模型不可用
            </option>
          )}
          {d.models.map((m) => (
            <option value={m.key} key={m.key}>
              {getModelDisplayName(m)} · {m.providerID}
            </option>
          ))}
        </select>
        {!!variants.length && (
          <select
            aria-label="推理强度"
            value={variant}
            onChange={(e) => set({ variant: e.target.value })}
          >
            <option value="">默认强度</option>
            {variants.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        )}
        <div className="spacer" />
        {!!total && (
          <button className="tokens" title="压缩上下文" onClick={compact}>
            {total.toLocaleString()}
            {selected?.limit?.context ? ' / ' + selected.limit.context.toLocaleString() : ''}
          </button>
        )}
        {busy && <Icon icon={Square} title="停止生成" onClick={stop} disabled={!online} />}
        <button
          className="primary send"
          disabled={!online || sending || (!text.trim() && !files.length)}
          title={busy ? '加入队列' : '发送'}
          aria-label={busy ? '加入队列' : '发送'}
          onClick={() => submit()}
        >
          {sending ? (
            <LoaderCircle size={17} className="spin" />
          ) : busy ? (
            <Clock3 size={17} />
          ) : (
            <ArrowUp size={18} />
          )}
        </button>
      </div>
    </div>
  )
}
