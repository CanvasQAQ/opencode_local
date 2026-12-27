import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from './Messages'
import { LocalRows } from './LocalRows'
import { address } from './projects.mjs'
import { cliEngine } from '../desktop/engines.cjs'
import { EngineMark } from './EngineIcon'

function cacheSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / 1024 ** 2).toFixed(1) + ' MiB'
}

export default function CacheDialog({ desk, close }) {
  const scroll = useRef()
  const selection = useRef()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(desk.cacheError)
  const [stats, setStats] = useState()
  const [term, setTerm] = useState('')
  const [results, show] = useState(null)
  const [detail, open] = useState()
  const [page, display] = useState()
  const [before, older] = useState()
  const { desktop, cacheLimit } = desk
  function back() {
    open()
    display()
    older()
  }
  useLayoutEffect(() => {
    if (detail || !selection.current) return
    const { index, top } = selection.current
    selection.current = null
    if (scroll.current) {
      scroll.current.scrollTop = top
      scroll.current.children[index]?.focus({ preventScroll: true })
    }
  }, [detail])
  useEffect(() => {
    let active = true
    desktop.cache({ action: 'stats' }).then((r) => {
      if (!active) return
      if (r?.error) setError(r.error)
      else setStats(r)
    })
    return () => {
      active = false
    }
  }, [])
  useEffect(() => {
    if (!cacheLimit || busy || detail) return
    let active = true
    const timer = setTimeout(
      async () => {
        const r = await desktop.cache({ action: 'search', term })
        if (!active) return
        if (r?.error) setError(r.error)
        else show(r)
      },
      term ? 220 : 0,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [cacheLimit, busy, term, detail])
  useEffect(() => {
    if (!detail) return
    let active = true
    const { id, directory, sessionID } = detail
    desktop.cache({ action: 'read', id, directory, sessionID, before }).then((r) => {
      if (!active) return
      if (r?.error) return setError(r.error)
      const el = scroll.current
      const top = el.scrollHeight - el.scrollTop
      display((prev) => (before ? { rows: [...r.rows, ...prev.rows], more: r.more } : r))
      requestAnimationFrame(() => {
        if (active) el.scrollTop = el.scrollHeight - (before ? top : 0)
      })
    })
    return () => {
      active = false
    }
  }, [detail, before])
  async function change(action, limit) {
    if (
      ((!limit && cacheLimit) || action === 'clear') &&
      !confirm(
        '清空本机缓存的会话标题、聊天记录和已保存的草稿？远端会话和用于续聊的会话 ID 会保留。',
      )
    )
      return
    setBusy(true)
    setError('')
    show(null)
    const result = await desk.configure(action, limit)
    if (result?.error) setError(result.error)
    else setStats(result)
    setBusy(false)
  }
  const host = desk.hosts.get(detail?.id)
  const target = host?.projects.get(detail.directory)
  const available =
    target &&
    (!target.d.ready ||
      target.cli.sessions.has(detail.sessionID) ||
      target.d.session.some((s) => s.id === detail.sessionID))
  const locationOf = (row) => {
    const profile = desk.profiles.find((p) => p.id === row.id)
    const name = profile ? address(profile) : ''
    return [name, row.directory].filter(Boolean).join(' · ')
  }
  return (
    <div
      className="cacheSettings"
      onKeyDown={(event) => {
        if (detail && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          back()
        }
      }}
    >
      {detail && (
        <header className="row recordHeader">
          <Icon autoFocus icon={ArrowLeft} title="返回记录列表" onClick={back} />
          <div>
            <b title={detail.title}>
              <EngineMark engine={cliEngine(detail.sessionID)} />
              {detail.title || '本地记录'}
            </b>
            <small title={locationOf(detail)}>{locationOf(detail)}</small>
          </div>
          {available && (
            <Button
              size="sm"
              variant="neutral"
              onClick={() => {
                close()
                desk.select(host, detail.directory, detail.sessionID)
              }}
            >
              打开会话
            </Button>
          )}
        </header>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {detail ? (
        <div ref={scroll} className="localBody">
          {page?.more && (
            <button
              className="more"
              onClick={() => older({ id: page.rows[0].id, created: page.rows[0].created })}
            >
              展开更早的消息
            </button>
          )}
          <LocalRows rows={page?.rows || []} />
        </div>
      ) : (
        <>
          <div className="preference cacheLimit">
            <div>
              <label htmlFor="cacheLimit">本地缓存</label>
              <small id="cachePrivacy">标题、路径、聊天正文和文字草稿以明文保存在本机</small>
            </div>
            <select
              id="cacheLimit"
              aria-describedby="cachePrivacy"
              value={cacheLimit}
              disabled={busy}
              onChange={(e) => change('configure', Number(e.target.value))}
            >
              <option value={0}>{cacheLimit ? '关闭并清空' : '关闭'}</option>
              {[64, 256, 512].map((n) => (
                <option key={n} value={n}>
                  {n} MiB
                </option>
              ))}
            </select>
          </div>
          {(cacheLimit > 0 || error) && (
            <div className="row cacheUsage">
              {cacheLimit > 0 && stats && (
                <small>
                  {stats.count} 个会话 · {cacheSize(stats.bytes)}
                </small>
              )}
              <div className="spacer" />
              <button
                type="button"
                aria-label="清空本地记录"
                disabled={busy}
                onClick={() => change('clear')}
              >
                <Trash2 size={14} aria-hidden="true" />
                清空记录
              </button>
            </div>
          )}
          {cacheLimit > 0 && (
            <>
              <div className="cacheSearch">
                <Search size={15} aria-hidden="true" />
                <Input
                  type="search"
                  aria-label="搜索本地记录"
                  value={term}
                  onChange={(e) => setTerm(e.target.value)}
                  placeholder="搜索标题或正文"
                />
              </div>
              <div className="localBody" ref={scroll}>
                {results?.map((row, index) => (
                  <button
                    className="localLink"
                    key={JSON.stringify([row.id, row.directory, row.sessionID])}
                    onClick={() => {
                      selection.current = { index, top: scroll.current.scrollTop }
                      open(row)
                    }}
                  >
                    <span title={row.title || row.sessionID}>
                      <EngineMark engine={cliEngine(row.sessionID)} />
                      {row.title || row.sessionID}
                    </span>
                    <small title={locationOf(row)}>{locationOf(row)}</small>
                  </button>
                ))}
                {results?.length === 0 && !error && !busy && (
                  <small>{term ? '无匹配会话' : '暂无本地记录'}</small>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
