import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Icon } from './Messages'
import { LocalRows } from './LocalRows'
import { address } from './projects.mjs'

export default function CacheDialog({ desk, close }) {
  const scroll = useRef()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(desk.cacheError)
  const [stats, setStats] = useState()
  const [term, setTerm] = useState('')
  const [results, show] = useState([])
  const [detail, open] = useState()
  const [page, display] = useState()
  const [before, older] = useState()
  const { desktop, cacheLimit } = desk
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
      !confirm('清空这台电脑上的会话目录、聊天记录和已保存的草稿？远端会话不会受影响。')
    )
      return
    setBusy(true)
    setError('')
    show([])
    const result = await desk.configure(action, limit)
    if (result?.error) setError(result.error)
    else setStats(result)
    setBusy(false)
  }
  const host = desk.hosts.get(detail?.id)
  const target = host?.projects.get(detail.directory)
  const available =
    target && (!target.d.ready || target.d.session.some((s) => s.id === detail.sessionID))
  const locationOf = (row) => {
    const profile = desk.profiles.find((p) => p.id === row.id)
    const name = profile ? address(profile) : ''
    return name + ' · ' + row.directory
  }
  return (
    <div className="cacheSettings">
      {detail && (
        <header className="row">
          <Icon
            icon={ArrowLeft}
            title="返回记录列表"
            onClick={() => {
              open()
              display()
              older()
            }}
          />
          <b>{detail?.title || '本地记录'}</b>
          <div className="spacer" />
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
        <>
          <small>{locationOf(detail)} · 本地副本</small>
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
        </>
      ) : (
        <>
          <div className="row">
            <label htmlFor="cacheLimit">本地缓存</label>
            <select
              id="cacheLimit"
              value={cacheLimit}
              disabled={busy}
              onChange={(e) => change('configure', Number(e.target.value))}
            >
              <option value={0}>关闭</option>
              {[64, 256, 512].map((n) => (
                <option key={n} value={n}>
                  {n} MiB
                </option>
              ))}
            </select>
            <div className="spacer" />
            {cacheLimit > 0 && stats && (
              <small>
                {stats.count} 个会话 · {(stats.bytes / 1048576).toFixed(1)} MiB
              </small>
            )}
            {(cacheLimit > 0 || error) && (
              <Icon
                icon={Trash2}
                title="清空本地记录"
                disabled={busy}
                onClick={() => change('clear')}
              />
            )}
          </div>
          <small>会话标题、路径、聊天文字和文字草稿以明文保存在本机。关闭时清空本地记录。</small>
          {cacheLimit > 0 && (
            <>
              <Input
                type="search"
                aria-label="搜索本地记录"
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder="搜索标题或正文"
              />
              <div className="localBody">
                {results.map((row) => (
                  <button
                    className="localLink"
                    key={JSON.stringify([row.id, row.directory, row.sessionID])}
                    onClick={() => open(row)}
                  >
                    <span>{row.title || row.sessionID}</span>
                    <small>{locationOf(row)}</small>
                  </button>
                ))}
                {!results.length && !error && !busy && (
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
