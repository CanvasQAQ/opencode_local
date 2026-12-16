import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AtSign,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  Download,
  Ellipsis,
  File,
  FileDiff,
  Folder,
  FolderOpen,
  GitBranch,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import hljs from 'highlight.js/lib/common'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import './inspector.css'
import ContextMenu from './ContextMenu'
import { usePlugin } from './Plugins'
import Select from './Select'

const encode = encodeURIComponent
const tabs = { files: '文件', changes: '变更', terminal: '终端', tools: '工具' }
const asList = (value) => (Array.isArray(value) ? value : [])

// Paths originate from the remote Unix host, including file URIs from LSP.
function relative(path, root) {
  if (typeof path !== 'string') return ''
  if (path.startsWith('file://')) {
    try {
      const url = new URL(path)
      if (url.host) return ''
      path = decodeURIComponent(url.pathname)
    } catch {
      return ''
    }
  }
  const prefix = root.replace(/\/+$/, '') + '/'
  if (path.startsWith(prefix)) path = path.slice(prefix.length)
  path = path.replace(/^\.\//, '').replace(/\/$/, '')
  return path
}

function useRead(api, path, revision, delay = 0) {
  const [state, set] = useState({})
  const [retry, bump] = useState(0)
  useEffect(() => {
    if (!path) return
    const ac = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const data = await api(path, { signal: ac.signal })
        if (!ac.signal.aborted) set({ path, data })
      } catch (e) {
        if (!ac.signal.aborted) set({ path, error: e.message })
      }
    }, delay)
    return () => {
      clearTimeout(timer)
      ac.abort()
    }
  }, [api, path, revision, retry, delay])
  const pending = path !== state.path
  return {
    data: pending ? undefined : state.data,
    message: pending ? (
      <p className="ins-note">读取中…</p>
    ) : state.error ? (
      <p className="ins-note" role="status">
        {state.error}
        <button
          onClick={() => {
            set({})
            bump((v) => v + 1)
          }}
        >
          重试
        </button>
      </p>
    ) : null,
  }
}

function IconButton({ label, children, ...props }) {
  return (
    <button className="ins-icon" type="button" title={label} aria-label={label} {...props}>
      {children}
    </button>
  )
}

function FileTree({ api, directory, parent = '.', depth = 0, revision, openFile, actions }) {
  const [expanded, set] = useState(new Set())
  const { data, message } = useRead(api, '/file?path=' + encode(parent), revision)
  if (message) return message
  const nodes = asList(data)
    .map((n) => ({ ...n, path: relative(n.path, directory) }))
    .filter((n) => n.path && n.path !== parent)
  if (!nodes.length) return <p className="ins-note">空目录</p>
  return nodes.map((node) => {
    const isDir = node.type === 'directory'
    const visible = expanded.has(node.path)
    const Toggle = visible ? ChevronDown : ChevronRight
    const Type = isDir ? (visible ? FolderOpen : Folder) : File
    const choose = () => {
      if (!isDir) return openFile({ path: node.path })
      const next = new Set(expanded)
      if (visible) next.delete(node.path)
      else next.add(node.path)
      set(next)
    }
    return (
      <React.Fragment key={node.path}>
        <button
          title={node.path}
          {...actions(node.path, isDir)}
          aria-expanded={isDir ? visible : undefined}
          onClick={choose}
          className={'ins-row' + (node.ignored ? ' ins-muted' : '')}
          style={{ paddingLeft: Math.min(depth, 10) * 13 + (isDir ? 4 : 23) }}
        >
          {isDir && <Toggle size={13} />}
          <Type size={15} />
          <span className="ins-clip">{node.name || node.path}</span>
        </button>
        {isDir && visible && (
          <FileTree
            {...{ api, directory, revision, openFile, actions }}
            parent={node.path}
            depth={depth + 1}
          />
        )}
      </React.Fragment>
    )
  })
}

function SearchResults({ api, directory, query, mode, revision, openFile, actions }) {
  const [limit, extend] = useState(100)
  useEffect(() => extend(100), [query, mode])
  const endpoint = {
    files: '/find/file?type=file&limit=' + limit + '&query=',
    text: '/find?pattern=',
    symbol: '/find/symbol?query=',
  }[mode]
  const { data, message } = useRead(api, endpoint + encode(query.trim()), revision, 280)
  if (message) return message
  const matches = asList(data)
    .map((v) => {
      if (mode === 'text')
        return {
          path: relative(v.path?.text, directory),
          line: v.line_number,
          label: v.lines?.text?.trim(),
        }
      if (mode === 'symbol')
        return {
          path: relative(v.location?.uri, directory),
          line: (v.location?.range?.start?.line ?? 0) + 1,
          label: v.name,
        }
      return { path: relative(v, directory) }
    })
    .filter((v) => v.path)
  if (!matches.length) return <p className="ins-note">未找到结果</p>
  return (
    <>
      {matches.map((item, i) => (
        <button
          key={i}
          className="ins-row"
          title={item.path}
          {...actions(item.path)}
          onClick={() => openFile(item)}
        >
          <File size={15} />
          <span className="ins-clip">
            {item.label || item.path}
            {item.label && (
              <small>
                {item.path}:{item.line}
              </small>
            )}
          </span>
        </button>
      ))}
      {mode === 'files' && data.length === limit && (
        <button onClick={() => extend((n) => n * 2)}>加载更多文件</button>
      )}
    </>
  )
}

function Source({ content, path, line }) {
  const pre = useRef()
  const html = useMemo(() => {
    const lang = path.split('.').pop().toLowerCase()
    if (content.length > 150000 || !hljs.getLanguage(lang)) return null
    // highlight.js escapes all source text and returns only its own highlighting markup.
    try {
      return { __html: hljs.highlight(content, { language: lang, ignoreIllegals: true }).value }
    } catch {
      return null
    }
  }, [path, content])
  useEffect(() => {
    if (line && pre.current) pre.current.scrollTop = (line - 4) * 20
  }, [path, line])
  return (
    <pre ref={pre} className="ins-source">
      <span aria-hidden="true" className="ins-gutter">
        {content
          .split('\n')
          .map((_, i) => i + 1)
          .join('\n')}
      </span>
      {html ? <code dangerouslySetInnerHTML={html} /> : <code>{content}</code>}
      {line > 0 && (
        <span aria-hidden="true" className="ins-marker" style={{ top: (line - 1) * 20 + 10 }} />
      )}
    </pre>
  )
}

function FilePreview({ api, file, back, onMention, revision, actions }) {
  const { path, line } = file
  const slash = path.lastIndexOf('/')
  const query = path.startsWith('/')
    ? new URLSearchParams({ directory: path.slice(0, slash) || '/', path: path.slice(slash + 1) })
    : new URLSearchParams({ path })
  const { data, message } = useRead(api, '/file/content?' + query, revision)
  const [selection, select] = useState('')
  const [copied, setCopied] = useState('')
  const view = useRef()
  const content = typeof data?.content === 'string' ? data.content : ''
  const binary = data?.type === 'binary' || data?.encoding === 'base64'
  const { preview } = usePlugin()
  React.useLayoutEffect(() => {
    if (binary || !data || typeof data.content !== 'string') return
    preview.current = { path, content }
    return () => {
      preview.current = null
    }
  }, [preview, binary, path, content, data])
  const image = data?.encoding === 'base64' && /^image\/(png|jpeg|webp|gif)$/i.test(data?.mimeType)
  useEffect(() => {
    const change = () => {
      const range = window.getSelection()
      select(
        range && view.current?.contains(range.anchorNode) && view.current?.contains(range.focusNode)
          ? range.toString()
          : '',
      )
    }
    document.addEventListener('selectionchange', change)
    return () => document.removeEventListener('selectionchange', change)
  }, [])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(''), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(selection || content)
      setCopied('已复制')
    } catch {
      setCopied('复制失败')
    }
  }
  const hold = (e) => e.preventDefault()
  return (
    <section className="ins-pane">
      <div className="ins-bar">
        <IconButton label="返回文件" onClick={back}>
          <ChevronLeft size={17} />
        </IconButton>
        <span className="ins-clip" title={path} {...actions(path)}>
          {path}
        </span>
        <small role="status">{copied}</small>
        {!message && !binary && (
          <IconButton
            label={selection ? '复制选区' : '复制文件内容'}
            onMouseDown={hold}
            onClick={copy}
          >
            <Clipboard size={15} />
          </IconButton>
        )}
        <IconButton
          label={selection ? '引用选区' : '引用文件'}
          onMouseDown={hold}
          onClick={() => onMention(path, selection || undefined)}
        >
          <AtSign size={16} />
        </IconButton>
        <IconButton label="文件操作" aria-haspopup="dialog" onClick={actions(path).onContextMenu}>
          <Ellipsis size={16} />
        </IconButton>
      </div>
      <div className="ins-pane" ref={view}>
        {message ||
          (image ? (
            <img
              className="ins-image"
              src={'data:' + data.mimeType + ';base64,' + content}
              alt={path}
            />
          ) : binary ? (
            <p className="ins-note">不支持预览此二进制文件</p>
          ) : (
            <Source {...{ content, path, line }} />
          ))}
      </div>
    </section>
  )
}

function Files({ api, directory, revision, onMention, linkedFile }) {
  const [query, search] = useState('')
  const [mode, setMode] = useState('files')
  const [file, openFile] = useState(null)
  const [target, menu] = useState(null)
  const [notice, notify] = useState(null)
  const [downloading, busy] = useState(false)
  useEffect(() => {
    if (!notice || notice.error) return
    const timer = setTimeout(() => notify(null), 2000)
    return () => clearTimeout(timer)
  }, [notice])
  function actions(path, folder = false) {
    const show = (e) => {
      e.preventDefault()
      const rect = e.currentTarget.getBoundingClientRect()
      menu({ path, folder, x: e.clientX || rect.left, y: e.clientY || rect.bottom })
    }
    return {
      'data-context': target?.path === path || undefined,
      onContextMenu: show,
      onKeyDown(e) {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) show(e)
      },
    }
  }
  async function copy(absolute) {
    menu(null)
    const path = target.path
    try {
      await navigator.clipboard.writeText(
        absolute && !path.startsWith('/') ? directory.replace(/\/+$/, '') + '/' + path : path,
      )
      notify({ text: '已复制路径' })
    } catch {
      notify({ text: '无法写入剪贴板', error: true })
    }
  }
  async function download() {
    menu(null)
    notify(null)
    busy(true)
    try {
      const result = await window.desktop.download(directory, target.path)
      if (result?.error) notify({ text: result.error, error: true })
      if (result?.saved) notify({ text: '已下载 ' + target.path.split('/').pop() })
    } catch {
      notify({ text: '下载失败，请重试', error: true })
    } finally {
      busy(false)
    }
  }
  useEffect(() => {
    if (linkedFile) openFile({ ...linkedFile, path: relative(linkedFile.path, directory) })
  }, [linkedFile])
  const props = { api, directory, revision, openFile, actions }
  return (
    <>
      <div className="ins-pane" hidden={!!file}>
        <div className="ins-bar">
          <Search size={15} />
          <input
            type="search"
            aria-label="搜索项目"
            value={query}
            placeholder={
              mode === 'text' ? '搜索内容或正则表达式' : mode === 'symbol' ? '搜索符号' : '搜索文件'
            }
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') search('')
              if (e.key === 'Enter' && mode === 'files' && query.trim())
                openFile({ path: relative(query, directory) })
            }}
          />
          <Select
            label="搜索范围"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'files', label: '文件名' },
              { value: 'text', label: '内容' },
              { value: 'symbol', label: '符号' },
            ]}
          />
        </div>
        <div className="ins-scroll" hidden={!!query.trim()}>
          <FileTree {...props} />
        </div>
        {query.trim() && (
          <div className="ins-scroll">
            <SearchResults {...props} query={query} mode={mode} />
          </div>
        )}
      </div>
      {file && (
        <FilePreview {...{ api, file, onMention, revision, actions }} back={() => openFile(null)} />
      )}
      {target && (
        <ContextMenu target={target} close={() => menu(null)} label="文件快捷操作">
          <button onClick={() => copy(true)}>
            <Copy size={14} />
            复制绝对路径
          </button>
          {!target.path.startsWith('/') && (
            <button onClick={() => copy(false)}>
              <Clipboard size={14} />
              复制相对路径
            </button>
          )}
          {!target.folder && (
            <>
              <button
                onClick={() => {
                  menu(null)
                  onMention(target.path)
                }}
              >
                <AtSign size={14} />
                引用到当前对话
              </button>
              <button onClick={download} disabled={downloading || target.path.startsWith('/')}>
                <Download size={14} />
                下载文件…
              </button>
            </>
          )}
        </ContextMenu>
      )}
      {(notice || downloading) && (
        <div className="ins-feedback" role={notice?.error ? 'alert' : 'status'}>
          {notice?.text || '正在下载…'}
          {notice?.error && (
            <IconButton label="关闭文件提示" onClick={() => notify(null)}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      )}
    </>
  )
}

function Patch({ value }) {
  if (!value || typeof value !== 'string') return <p className="ins-note">没有可显示的补丁</p>
  if (value.length > 150000) return <pre className="ins-patch">{value}</pre>
  return (
    <pre className="ins-patch">
      <code>
        {value.split('\n').map((line, key) => {
          const kind = line.startsWith('@@')
            ? 'hunk'
            : line[0] === '+' && !line.startsWith('+++ ')
              ? 'add'
              : line[0] === '-' && !line.startsWith('--- ')
                ? 'remove'
                : ''
          return (
            <span key={key} className={'ins-' + kind}>
              {line + '\n'}
            </span>
          )
        })}
      </code>
    </pre>
  )
}

function FileChange({ change, directory, onMention }) {
  const [expanded, setExpanded] = useState(false)
  const file = change.file || change.path
  const path = relative(file, directory)
  return (
    <details className="ins-change" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary className="ins-row">
        <ChevronRight className="ins-chevron" size={13} />
        <FileDiff size={15} />
        <span className="ins-clip" title={file}>
          {path || file}
        </span>
        <span className="ins-plus">+{change.additions ?? 0}</span>
        <span className="ins-minus">−{change.deletions ?? 0}</span>
      </summary>
      {expanded && <Patch value={change.patch} />}
      {path && change.status !== 'deleted' && (
        <button className="ins-action" onClick={() => onMention(path)}>
          <AtSign size={13} />
          引用文件
        </button>
      )}
    </details>
  )
}

function Changes({ api, revision, sessionID, directory, onMention }) {
  const [choice, set] = useState('session')
  const mode = choice === 'session' && !sessionID ? 'git' : choice
  const scope =
    mode === 'session'
      ? '/session/' + encode(sessionID) + '/diff'
      : '/vcs/diff?mode=' + mode + '&context=3'
  const { data, message } = useRead(api, scope, revision, 120)
  const branch = useRead(api, '/vcs', revision, 120).data?.branch
  return (
    <>
      <div className="ins-bar">
        <GitBranch size={15} />
        <span className="ins-clip">{branch || '当前项目'}</span>
        <Select
          label="变更范围"
          value={mode}
          onChange={set}
          options={[
            ...(sessionID ? [{ value: 'session', label: '本次会话' }] : []),
            { value: 'git', label: '工作区' },
            { value: 'branch', label: '分支对比' },
          ]}
        />
      </div>
      <div className="ins-scroll" key={scope}>
        {message || (!asList(data).length && <p className="ins-note">暂无变更</p>)}
        {asList(data).map((change, i) => (
          <FileChange key={change.file || change.path || i} {...{ change, directory, onMention }} />
        ))}
      </div>
    </>
  )
}

const labels = {
  connected: '已连接',
  disabled: '已停用',
  failed: '失败',
  error: '异常',
  needs_auth: '需认证',
  needs_client_registration: '需注册',
}
function ToolList({ api, revision, name, path, manage }) {
  const { data, message } = useRead(api, path, revision)
  const items = Array.isArray(data)
    ? data
    : Object.entries(data || {}).map(([name, value]) => ({
        name,
        status: value?.status,
        detail: value,
      }))
  return (
    <details open className="ins-tools">
      <summary className="ins-row">
        <ChevronRight size={13} className="ins-chevron" />
        {name}
      </summary>
      {message || (!items.length && <p className="ins-note">暂无条目</p>)}
      {items.map((item, i) => {
        const status =
          labels[item.status] ||
          (typeof item.enabled === 'boolean' ? (item.enabled ? '已启用' : '已停用') : '')
        return (
          <div className="ins-row" key={i}>
            <span className="ins-clip" title={item.name}>
              {typeof item === 'string' ? item : item.directory || item.name || item.id}
            </span>
            <small>{status || item.status}</small>
            {path === '/mcp' && (
              <button onClick={() => manage({ action: 'MCP 状态', name: item.name })}>详情</button>
            )}
            {path === '/mcp' && (
              <button
                onClick={() =>
                  manage({
                    action: item.status === 'connected' ? '断开 MCP' : '连接 MCP',
                    name: item.name,
                  })
                }
              >
                {item.status === 'connected' ? '断开' : '连接'}
              </button>
            )}
            {path === '/experimental/worktree' &&
              ['重置', '删除'].map((label) => (
                <button
                  key={label}
                  onClick={() => manage({ action: label + '工作树', tree: item.directory || item })}
                >
                  {label}
                </button>
              ))}
          </div>
        )
      })}
    </details>
  )
}

function Tools({ api, revision, manage }) {
  return (
    <div className="ins-scroll">
      <div className="chips">
        {['添加 MCP', '创建工作树', '初始化 Git', '应用补丁', '项目配置'].map((action) => (
          <button key={action} onClick={() => manage({ action })}>
            {action}
          </button>
        ))}
      </div>
      {[
        ['工作树', '/experimental/worktree'],
        ['语言服务', '/lsp'],
        ['MCP', '/mcp'],
        ['技能', '/skill'],
        ['格式化工具', '/formatter'],
      ].map(([name, path]) => (
        <ToolList key={path} {...{ api, revision, name, path, manage }} />
      ))}
    </div>
  )
}

function TerminalViewport({ id, api, directory, onExit }) {
  const host = useRef()
  const [state, setState] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!id || !host.current) return
    let alive = true,
      timer
    const el = host.current
    const term = new Terminal({
      theme: { background: '#1c1d21', foreground: '#f0f1f3', cursor: '#fafafa' },
      fontFamily: 'Menlo, Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.16,
      cursorStyle: 'bar',
      cursorBlink: true,
      scrollback: 3500,
      disableStdin: true,
      logLevel: 'off',
      linkHandler: { activate: () => {} },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    // Do not expose local clipboard contents or follow escape-sequence links.
    term.parser.registerOscHandler(52, () => true)
    term.parser.registerOscHandler(8, () => true)
    const path = '/pty/' + encode(id)
    const url = new URL('/api' + path + '/connect', location.origin)
    url.protocol = 'ws:'
    url.searchParams.set('directory', directory)
    url.searchParams.set('cursor', '0')
    let ws
    setState('正在连接终端…')
    const resize = () => {
      if (!el.clientWidth || !el.clientHeight) return
      fit.fit()
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (ws?.readyState !== WebSocket.OPEN) return
        const size = { rows: term.rows, cols: term.cols }
        api(path, { method: 'PUT', body: { size } }).catch(() => {
          if (alive && ws.readyState === WebSocket.OPEN) setState('无法同步终端尺寸')
        })
      }, 100)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    term.onData((data) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(data)
    })
    async function connect() {
      try {
        const token = await api(path + '/connect-token', { method: 'POST' })
        if (token?.ticket) url.searchParams.set('ticket', token.ticket)
      } catch (e) {
        if (![404, 405, 502].includes(e.status)) {
          if (alive) setState(e.message)
          return
        }
      }
      if (!alive) return
      ws = new WebSocket(url)
      ws.binaryType = 'arraybuffer'
      ws.onopen = () => {
        if (!alive) return
        term.options.disableStdin = false
        setState('')
        resize()
        term.focus()
      }
      ws.onmessage = (event) => {
        if (!alive) return
        if (typeof event.data === 'string') term.write(event.data)
        else {
          const bytes = new Uint8Array(event.data)
          // OpenCode sends a NUL-prefixed cursor marker after replay.
          if (bytes.length && bytes[0] !== 0) term.write(bytes)
        }
      }
      ws.onclose = (event) => {
        if (!alive) return
        term.options.disableStdin = true
        setState(event.code === 1000 || event.code === 4404 ? '终端已结束' : '终端连接已断开')
        onExit()
      }
    }
    connect()
    return () => {
      alive = false
      observer.disconnect()
      clearTimeout(timer)
      ws?.close()
      term.dispose()
    }
  }, [id, directory, api, attempt, onExit])
  return (
    <>
      {state && (
        <p className="ins-note" role="status">
          {state}
          {state === '终端连接已断开' && (
            <button onClick={() => retry((n) => n + 1)}>重新连接</button>
          )}
        </p>
      )}
      <div className="ins-terminal" ref={host} onKeyDown={(e) => e.stopPropagation()} />
    </>
  )
}

function Terminals({ api, directory, revision, manage }) {
  const [serial, bump] = useState(0)
  const [current, setCurrent] = useState('')
  const [busy, setBusy] = useState(false)
  const [warning, warn] = useState('')
  const [confirm, ask] = useState(false)
  const reload = React.useCallback(() => bump((n) => n + 1), [])
  const { data, message } = useRead(api, '/pty', revision + ':' + serial)
  const list = asList(data).filter((pty) => pty.status !== 'exited')
  function choose(id) {
    warn('')
    ask(false)
    setCurrent(id)
  }
  async function change(remove) {
    if (busy) return
    setBusy(true)
    try {
      if (remove) {
        await api('/pty/' + encode(current), { method: 'DELETE' })
        choose('')
      } else {
        const pty = await api('/pty', { method: 'POST', body: { cwd: directory } })
        if (!pty?.id) throw Error()
        choose(pty.id)
      }
      reload()
    } catch (error) {
      warn(
        error.message ||
          (remove ? '未能结束终端，请刷新后重试' : '未能创建终端，请检查服务权限并刷新'),
      )
    } finally {
      setBusy(false)
    }
  }
  const active = list.some((item) => item.id === current)
  return (
    <>
      <div className="ins-bar">
        <Select
          className="ins-clip"
          label="切换终端"
          disabled={busy}
          value={current}
          onChange={choose}
          options={[
            { value: '', label: '选择终端' },
            ...(current && !active ? [{ value: current, label: '当前终端' }] : []),
            ...list.map((p, i) => ({ value: p.id, label: p.title || '终端 ' + (i + 1) })),
          ]}
        />
        <button disabled={busy} onClick={() => manage({ action: '新建终端' })}>
          自定义
        </button>
        <IconButton label="新建终端" disabled={busy} onClick={() => change(false)}>
          <Plus size={16} />
        </IconButton>
        {current && (
          <IconButton label="结束终端" disabled={!active || busy} onClick={() => ask(true)}>
            <Trash2 size={15} />
          </IconButton>
        )}
      </div>
      {confirm && (
        <p role="alert" className="ins-note">
          结束该终端及运行中的进程？
          <button onClick={() => ask(false)} disabled={busy}>
            取消
          </button>
          <button className="ins-minus" disabled={busy || !active} onClick={() => change(true)}>
            结束
          </button>
        </p>
      )}
      {warning && (
        <p className="ins-note" role="alert">
          {warning}
        </p>
      )}
      {message}
      {current ? (
        <TerminalViewport key={current} id={current} {...{ api, directory }} onExit={reload} />
      ) : (
        !message && (
          <p className="ins-note">{list.length ? '选择上方终端以继续' : '暂无运行中的终端'}</p>
        )
      )}
    </>
  )
}

function usePanelWidth(saved, save, collapsed) {
  const [viewport, setViewport] = useState(window.innerWidth)
  const [drag, setDrag] = useState(null)
  const offset = useRef(0)
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  // Leave the chat and the optional session sidebar their CSS minimum widths.
  const min = 270
  const max = Math.max(min, viewport - 340 - (collapsed ? 0 : 190))
  const clamp = (value) => Math.round(Math.max(min, Math.min(max, value)))
  const width = clamp(drag ?? saved ?? Math.min(viewport * 0.36, 420))
  const handle = {
    'aria-valuemin': min,
    'aria-valuemax': max,
    'aria-valuenow': width,
    onPointerDown(e) {
      if (!e.isPrimary || e.button !== 0) return
      e.preventDefault()
      offset.current = width + e.clientX
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove(e) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) setDrag(clamp(offset.current - e.clientX))
    },
    onPointerUp(e) {
      if (e.currentTarget.hasPointerCapture(e.pointerId) && drag !== null)
        save(clamp(offset.current - e.clientX))
    },
    onLostPointerCapture: () => setDrag(null),
    onDoubleClick: () => save(undefined),
    onKeyDown(e) {
      const sizes = {
        ArrowLeft: width + 16,
        ArrowRight: width - 16,
        Home: min,
        End: max,
        Enter: undefined,
      }
      if (!Object.hasOwn(sizes, e.key)) return
      e.preventDefault()
      save(e.key === 'Enter' ? undefined : clamp(sizes[e.key]))
    },
  }
  return { width, handle }
}

export default function Inspector({
  pluginPanel,
  pluginActions,
  inspectorWidth,
  resizeInspector,
  collapsed,
  directory,
  sessionID,
  tab,
  onTab,
  onClose,
  onMention,
  api,
  revision,
  online = true,
  linkedFile,
  manage,
  panelVersion,
}) {
  const [manual, refresh] = useState(0)
  const { width, handle } = usePanelWidth(inspectorWidth, resizeInspector, collapsed)
  const [updated, update] = useState(revision)
  const [opened, remember] = useState(() => new Set([tab]))
  const apiRef = useRef(api)
  apiRef.current = api
  const request = React.useCallback((...args) => apiRef.current(...args), [])
  useEffect(() => {
    if (!opened.has(tab)) remember((prev) => new Set([...prev, tab]))
  }, [tab, opened])
  useEffect(() => {
    const timer = setTimeout(() => update(revision), 500)
    return () => clearTimeout(timer)
  }, [revision])
  const stamp = String(updated) + ':' + manual
  return (
    <aside className="inspector" aria-label="项目检查器" style={{ width }}>
      <div
        className="ins-resize"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="调整右侧栏宽度"
        title="拖动调整宽度，双击复原"
        {...handle}
      />
      <div className="ins-tabs">
        {Object.entries(tabs).map(([key, title]) => (
          <button key={key} aria-pressed={tab === key} onClick={() => onTab(key)}>
            {title}
          </button>
        ))}
        <span className="ins-clip" />
        {pluginActions}
        {tab !== 'plugin' && (
          <IconButton label="刷新面板" onClick={() => refresh((n) => n + 1)} disabled={!online}>
            <RefreshCw size={14} />
          </IconButton>
        )}
        <IconButton label="关闭面板" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      {online && tab === 'plugin' && pluginPanel}
      {!online ? (
        <p role="status" className="ins-note">
          连接已断开
        </p>
      ) : (
        Object.entries({ files: Files, changes: Changes, terminal: Terminals, tools: Tools }).map(
          ([name, Panel]) =>
            (tab === name || opened.has(name)) && (
              <div className="ins-pane" key={name} hidden={tab !== name}>
                <Panel
                  {...{ directory, sessionID, onMention, linkedFile, manage }}
                  api={request}
                  revision={
                    name === 'terminal' || name === 'tools'
                      ? manual + ':' + panelVersion
                      : stamp + ':' + panelVersion
                  }
                />
              </div>
            ),
        )
      )}
    </aside>
  )
}
