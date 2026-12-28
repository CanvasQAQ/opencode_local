import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Icon } from './Messages'
import { textRecord } from './local-history.mjs'
import { draftOf } from './outbox.mjs'
import { address } from './projects.mjs'
import { defaultEngine, engines } from '../desktop/engines.cjs'

export function handoffText(d, session) {
  const rows = d.message[session.id] || []
  const marker = session.revert?.messageID
  const visible = marker
    ? rows.slice(
        0,
        Math.max(
          0,
          rows.findIndex((m) => m.id === marker),
        ),
      )
    : rows
  const request = visible.findLastIndex((m) => m.role === 'user' && textRecord(d, m.id))
  const response = visible
    .slice(request < 0 ? 0 : request + 1)
    .findLast((m) => m.role === 'assistant' && m.time?.completed && !m.error && textRecord(d, m.id))
  return [
    request >= 0 && '任务\n' + textRecord(d, visible[request].id),
    response && '已有进展\n' + textRecord(d, response.id),
  ]
    .filter(Boolean)
    .join('\n\n')
}

// Handoff creates a local draft. No attachment, file reference,
// hidden context or background send is carried to a different machine.
export function Handoff({ host, source, close }) {
  const dialog = useRef()
  const { desk } = host
  const sameProject = !!source.targetEngine
  const [engine, changeEngine] = useState(source.targetEngine || defaultEngine)
  const heading = sameProject ? '交接给 ' + engine.label : '交接到其他主机'
  const hosts = sameProject
    ? [host]
    : [...desk.hosts.values()].filter((h) => h !== host && h.projects.size)
  const [key, choose] = useState(hosts[0]?.id || '')
  const [path, select] = useState(hosts[0]?.ctx.directory || '')
  const [id, session] = useState(engine.draft)
  const [text, edit] = useState(source.text)
  const h = hosts.find((item) => item.id === key)
  const project = h?.projects.get(path)
  const sessions =
    (project
      ? engine !== defaultEngine
        ? project.cli.d.session.filter((s) => s.engine === engine)
        : project.d.ready || project.d.session.length
          ? project.d.session
          : project.d.cached
      : []
    )
      .filter((s) => !s.time?.archived)
      .sort((a, b) => b.time?.updated - a.time?.updated) || []
  const draft = h?.drafts[path + '\0' + id]
  const valid =
    project &&
    (id === engine.draft || sessions.some((s) => s.id === id)) &&
    text.trim() &&
    !draft?.sending
  function apply() {
    if (!valid) return
    const target = draftOf(h.drafts, path + '\0' + id)
    target.text = [target.text, text.trim()].filter(Boolean).join('\n\n')
    project.disk.draft(id, target.text)
    close()
    desk.select(h, path, id)
    project.update()
    requestAnimationFrame(() => document.querySelector('footer.page textarea')?.focus())
  }
  useEffect(() => {
    dialog.current.showModal()
  }, [])
  return (
    <dialog
      className="localDialog handoff"
      ref={dialog}
      onClose={close}
      aria-label={heading}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="row">
        <b>{heading}</b>
        <div className="spacer" />
        <Icon title="关闭" icon={X} onClick={close} />
      </header>
      {!sameProject && (
        <>
          <label>
            目标主机
            <select
              value={key}
              onChange={(e) => {
                const target = desk.hosts.get(e.target.value)
                choose(target.id)
                select(target.ctx.directory)
                session(engine.draft)
              }}
            >
              {hosts.map((item) => (
                <option key={item.id} value={item.id}>
                  {address(item.profile)}
                </option>
              ))}
            </select>
          </label>
          <label>
            目标项目
            <select
              value={path}
              onChange={(e) => {
                select(e.target.value)
                session(engine.draft)
              }}
            >
              {h?.ctx.projects.map((dir) => (
                <option key={dir}>{dir}</option>
              ))}
            </select>
          </label>
          <label>
            目标引擎
            <select
              value={engine.value}
              onChange={(e) => {
                const next = engines.find((entry) => entry.value === e.target.value)
                changeEngine(next)
                session(next.draft)
              }}
            >
              {engines.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <label>
        目标会话
        <select value={id} onChange={(e) => session(e.target.value)}>
          <option value={engine.draft}>新会话</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title || s.id}
            </option>
          ))}
        </select>
      </label>
      <textarea
        aria-label="交接内容"
        placeholder="交接内容"
        value={text}
        onChange={(e) => edit(e.target.value)}
      />
      <div className="row">
        <small>
          {!h
            ? '请先在其他主机添加项目'
            : !path
              ? '请先在目标主机添加项目'
              : '仅追加到本地草稿，确认后再发送。'}
        </small>
        <div className="spacer" />
        <Button disabled={!valid} onClick={apply}>
          写入草稿
        </Button>
      </div>
    </dialog>
  )
}
