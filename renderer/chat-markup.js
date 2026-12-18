import { marked } from 'marked'
import {
  renderMarkdownSync,
  MAX_MARKDOWN_IMAGE_COUNT,
} from '@/components/chat/markdown/markdownCore'
import hljs from 'highlight.js/lib/common'
import { parsePath, findPaths } from './chat-paths.mjs'
import { addCopyButtons } from './message-copy'

export function attachment(source, directory, filename) {
  if (typeof source !== 'string' || !source) return null
  const data = /^data:image\/(png|jpeg|webp|gif);base64,/i.exec(source)
  if (data) return { image: true, url: source, name: filename || 'image.' + data[1] }
  const file = parsePath(source, directory, 'link')
  return file && { ...file, name: filename || file.path.split('/').pop() }
}

// The upstream label renderer keeps browser image requests out of the document.
// Recover the original targets from Markdown tokens, never from a displayed basename.
function labelImages(root, text, directory, link) {
  const labels = root.querySelectorAll('[data-openchamber-markdown-image-label]')
  if (!labels.length) return
  const sources = []
  try {
    marked.walkTokens(marked.lexer(text), (token) => {
      if (token.type === 'image') sources.push(token.href)
    })
  } catch {
    return
  }
  if (sources.length !== labels.length) return
  labels.forEach((el, i) => {
    const file = attachment(sources[i], directory)
    if (file?.image) el.replaceWith(link(file, el.textContent))
  })
}

export function chatMarkup(text, directory, user) {
  const template = document.createElement('template')
  const root = template.content
  const files = []
  function link(file, label) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'file-link'
    button.dataset.chatRef = files.length
    button.textContent = label || file.raw || file.name
    button.title = file.raw || file.name
    files.push(file)
    return button
  }
  if (user) root.textContent = text
  else {
    template.innerHTML = renderMarkdownSync(text, 'label')
    root
      .querySelectorAll('img,video,iframe,audio,source,object,embed,link,form,style')
      .forEach((el) => el.remove())
    // Some providers decorate a Markdown disclosure with a literal triangle.
    // Strip only the marker on thinking labels. Keep inline formatting and code.
    root.querySelectorAll('details[data-md-details] > summary').forEach((summary) => {
      const label = summary.textContent.trimStart()
      const marker = /^[▶▷▸▼▽▾]\uFE0F?\s*(?=思考|推理|think(?:ing)?\b|reasoning\b)/i.exec(label)
      if (!marker) return
      const walker = document.createTreeWalker(summary, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        if (!node.data.trim()) continue
        if (!node.parentElement.closest('code'))
          node.data = node.data.trimStart().slice(marker[0].length)
        break
      }
    })
    labelImages(root, text, directory, link)
    root.querySelectorAll('[href],[src],[srcset]').forEach((el) => {
      if (el.tagName === 'A') {
        const file = parsePath(el.getAttribute('href'), directory, 'link')
        if (file) el.replaceWith(link(file, el.textContent))
      }
      for (const attr of ['href', 'src', 'srcset', 'target']) el.removeAttribute(attr)
    })
    root.querySelectorAll('pre code').forEach((el) => {
      const lang = el.className.match(/language-([\w+-]+)/)?.[1]
      if (lang && hljs.getLanguage(lang) && el.textContent.length < 80000)
        el.innerHTML = hljs.highlight(el.textContent, {
          language: lang,
          ignoreIllegals: true,
        }).value
    })
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes = []
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (
      !node.parentElement?.closest(
        'pre,button,a,svg,math,.katex,[data-openchamber-markdown-image-label]',
      )
    )
      nodes.push(node)
  }
  for (const node of nodes) {
    const raw = node.data
    if (node.parentElement?.matches('code')) {
      const file = parsePath(raw, directory, 'code')
      if (file) node.replaceWith(link(file, raw))
      continue
    }
    const matches = findPaths(raw, directory)
    if (!matches.length) continue
    const fragment = document.createDocumentFragment()
    let offset = 0
    for (const match of matches) {
      fragment.append(raw.slice(offset, match.start), link(match, match.raw))
      offset = match.end
    }
    fragment.append(raw.slice(offset))
    node.replaceWith(fragment)
  }
  if (user) return { blocks: [{ html: template.innerHTML, images: [] }], files }
  addCopyButtons(root)

  // Group thumbnails with the paragraph/list/table that produced them. React
  // owns the interactive image elements, never the untrusted Markdown.
  const blocks = []
  const seen = new Set()
  let html = ''
  for (const node of root.childNodes) {
    html += node.outerHTML ?? escapeText(node.textContent)
    if (!node.querySelectorAll) continue
    const images = []
    for (const el of node.querySelectorAll('button[data-chat-ref]')) {
      const file = files[el.dataset.chatRef]
      if (!file?.image || seen.size >= MAX_MARKDOWN_IMAGE_COUNT) continue
      const key = file.absolute || file.url
      if (seen.has(key)) continue
      seen.add(key)
      images.push(file)
    }
    if (images.length) {
      blocks.push({ html, images })
      html = ''
    }
  }
  if (html.trim() || !blocks.length) blocks.push({ html, images: [] })
  return { blocks, files }
}

function escapeText(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
