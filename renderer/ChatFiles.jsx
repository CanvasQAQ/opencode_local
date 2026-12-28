import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { AtSign, Clipboard, Copy, Download, Image as Picture, RefreshCw } from 'lucide-react'
import ContextMenu from './ContextMenu'
import { Notice, useFeedback } from './Feedback'
import ImageViewer from './ImageViewer'
import { parsePath } from './chat-paths.mjs'
import { chatMarkup, attachment } from './chat-markup'
import { copyImage, imageReader } from './chat-images'
import './chat-files.css'

const Files = createContext(null)
const filename = (file) => file.name || file.path.split('/').pop()

function interactions(open, menu) {
  return {
    onClick: open,
    onContextMenu: menu,
    onKeyDown(e) {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) menu(e)
    },
  }
}

function Thumbnail({ file, turn }) {
  const { reader, open, showMenu } = useContext(Files)
  const target = useRef()
  const [url, setUrl] = useState('')
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  const name = filename(file)
  useEffect(() => {
    let current = true
    setUrl('')
    fail('')
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        reader.load(file, turn, attempt > 0).then(
          (src) => current && setUrl(src),
          (err) => current && fail(err.message || '无法加载图片'),
        )
      },
      { rootMargin: '120px' },
    )
    observer.observe(target.current)
    return () => {
      current = false
      observer.disconnect()
    }
  }, [file, turn, reader, attempt])
  return (
    <button
      type="button"
      ref={target}
      className="chat-image"
      title={error || file.raw || name}
      aria-label={(error ? '重试加载 ' : '查看图片 ') + name}
      {...interactions(
        () => {
          if (!error) return open(file, turn, url)
          retry((n) => n + 1)
        },
        (e) => showMenu(e, file, turn, url),
      )}
    >
      {error ? (
        <>
          <RefreshCw size={14} />
          <span>
            {name} · {error}
          </span>
        </>
      ) : url ? (
        <img
          src={url}
          alt={name}
          decoding="async"
          loading="lazy"
          onError={() => fail('图片无法解码')}
        />
      ) : (
        <>
          <Picture size={15} />
          <span>{name}</span>
        </>
      )}
    </button>
  )
}

function Markup({ html, ...props }) {
  const ref = useRef()
  useLayoutEffect(() => {
    // A streamed Markdown block can replace a native disclosure on every
    // delta. Preserve its user's choice and keyboard focus across updates.
    const root = ref.current
    const summaries = () => root.querySelectorAll('details[data-md-details] > summary')
    const previous = summaries()
    const focused = document.activeElement
    root.innerHTML = html // Only the sanitized output of chatMarkup.
    if (previous.length)
      summaries().forEach((summary, i) => {
        const old = previous[i]
        if (!old || old.textContent !== summary.textContent) return
        summary.parentElement.open = old.parentElement.open
        if (old === focused) summary.focus({ preventScroll: true })
      })
  }, [html])
  return <div ref={ref} {...props} />
}

export const ChatText = memo(function ChatText({ text, user, turn, preview }) {
  const { directory, open, showMenu } = useContext(Files)
  const { blocks, files } = useMemo(
    () => chatMarkup(text, directory, user),
    [text, directory, user],
  )
  const pick = (e) => files[e.target.closest('button[data-chat-ref]')?.dataset.chatRef]
  return blocks.map(({ html, images }, i) => (
    <div key={i} className="chat-text">
      <Markup
        className={user ? 'userText' : 'markdown'}
        html={html}
        {...interactions(
          (e) => {
            const file = pick(e)
            if (file) open(file, turn)
          },
          (e) => {
            const file = pick(e)
            if (file) showMenu(e, file, turn)
          },
        )}
      />
      {preview && images.length > 0 && (
        <div className="chat-images">
          {images.map((file, index) => (
            <Thumbnail key={index} {...{ file, turn }} />
          ))}
        </div>
      )}
    </div>
  ))
})

export function ChatAttachment({ part, turn }) {
  const { directory, open, showMenu } = useContext(Files)
  const file = useMemo(() => {
    const source = attachment(part.source?.path, directory, part.filename)
    const file = attachment(part.url, directory, part.filename)
    if (file?.url && source?.image) return { ...source, url: file.url }
    return file || source
  }, [part.url, part.source?.path, part.filename, directory])
  if (!file) return <span className="fileLabel">{part.filename || part.mime}</span>
  if (file.image) return <Thumbnail {...{ file, turn }} />
  return (
    <button
      className="fileLabel"
      title={file.raw}
      {...interactions(
        () => open(file, turn),
        (e) => showMenu(e, file, turn),
      )}
    >
      {filename(file)}
    </button>
  )
}

// A path from a tool is a navigation hint, never an instruction to read a file.
export function ToolFile({ path, turn }) {
  const { directory, open, showMenu } = useContext(Files)
  const file = parsePath(path, directory, 'code')
  if (!file?.relative || path.endsWith('…')) return null
  return (
    <button
      type="button"
      className="fileLabel"
      title={file.absolute}
      aria-label={'打开文件 ' + file.relative}
      {...interactions(
        () => open(file, turn),
        (e) => showMenu(e, file, turn),
      )}
    >
      {file.relative}
    </button>
  )
}

export default function ChatFiles({ directory, route, online, openFile, onMention, children }) {
  const feedback = useFeedback()
  const [target, menu] = useState(null)
  const [viewer, view] = useState(null)
  const [notice, notify] = useState(null)
  const reader = useMemo(() => imageReader(directory, online, route), [directory, online, route])
  useEffect(() => () => reader.close(), [reader])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => notify(null), notice.error ? 4000 : 1400)
    return () => clearTimeout(timer)
  }, [notice])
  async function perform(work, message) {
    menu(null)
    try {
      const result = await work()
      if (message && result !== false) notify({ text: message })
    } catch (error) {
      notify({ text: error.message || '操作失败，请重试', error: true })
    }
  }
  function open(file, turn, src) {
    if (!file.image) return openFile({ path: file.path, line: file.line })
    perform(async () => {
      const url = src || (await reader.load(file, turn))
      view({ url, name: filename(file), raw: file.raw })
    })
  }
  function showMenu(e, file, turn, url) {
    e.preventDefault()
    const rect = e.target.closest('button').getBoundingClientRect()
    menu({ file, turn, url, x: e.clientX || rect.left, y: e.clientY || rect.bottom })
  }
  // Keep finished messages independent of composer edits and streaming updates.
  const actions = useMemo(
    () => ({ directory, reader, open, showMenu }),
    [directory, reader, openFile],
  )
  const file = target?.file
  const getUrl = async () => target.url || reader.load(file, target.turn)
  const copy = (value) => perform(() => navigator.clipboard.writeText(value), '已复制路径')
  function download() {
    menu(null)
    feedback.download(filename(file), async (progress) =>
      file.image
        ? window.desktop.saveImage(filename(file), await getUrl())
        : window.desktop.download(directory, file.relative, progress, route),
    )
  }
  return (
    <Files.Provider value={actions}>
      {children}
      {target && (
        <ContextMenu label="消息文件操作" target={target} close={() => menu(null)}>
          {file.image && (
            <button onClick={() => perform(async () => copyImage(await getUrl()), '已复制图片')}>
              <Picture size={14} />
              复制图片
            </button>
          )}
          {file.raw && (
            <button onClick={() => copy(file.raw)}>
              <Clipboard size={14} />
              复制原始路径
            </button>
          )}
          {file.absolute && file.absolute !== file.raw && (
            <button onClick={() => copy(file.absolute)}>
              <Copy size={14} />
              复制绝对路径
            </button>
          )}
          {file.relative && file.relative !== file.raw && (
            <button onClick={() => copy(file.relative)}>
              <Copy size={14} />
              复制相对路径
            </button>
          )}
          {file.path && (
            <button
              onClick={() => {
                menu(null)
                onMention(file.path)
              }}
            >
              <AtSign size={14} />
              引用到当前对话
            </button>
          )}
          {(file.image || file.relative) && (
            <button onClick={download}>
              <Download size={14} />
              {file.image ? '下载图片…' : '下载文件…'}
            </button>
          )}
        </ContextMenu>
      )}
      {notice && (
        <Notice
          className={'copied' + (notice.error ? ' error' : '')}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.text}
        </Notice>
      )}
      {viewer && (
        <ImageViewer
          image={viewer}
          close={() => view(null)}
          copyImage={() => copyImage(viewer.url)}
          copyPath={() => navigator.clipboard.writeText(viewer.raw)}
          download={() =>
            feedback.download(viewer.name, () => window.desktop.saveImage(viewer.name, viewer.url))
          }
        />
      )}
    </Files.Provider>
  )
}
