// In prose a dot is ambiguous (domains, versions, property access). Accept a
// wider range of extensions once a directory or an explicit link is present.
const fileName =
  /^(?:README|CHANGELOG|LICENSE|Makefile|Dockerfile|Gemfile|Procfile|\.env(?:\.[\w-]+)?|\.(?:gitignore|dockerignore|npmrc|bashrc|zshrc|editorconfig))$/i
const suffixes = new Set(
  `
  js jsx ts tsx cjs mjs mts cts vue svelte html htm css scss less py pyi ipynb go rs c cpp cc hpp h
  java kt swift rb php cs dart lua r sh bash zsh fish ps1 bat sql proto graphql json jsonl jsonc yaml
  yml toml xml ini conf cfg lock md mdx rst txt log diff patch csv tsv pdf tex doc docx xls xlsx ppt
  pptx svg png jpeg jpg gif webp ico bmp tif tiff avif mp3 mp4 wav mov webm zip gz tar bin
`
    .trim()
    .split(/\s+/),
)
const unsafe = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\\]/
const command =
  /^(?:cat|ls|cd|cp|mv|rm|git|rg|grep|node|python\d*|bash|sh|npm|pnpm|yarn|sudo|curl|open|echo)\s/

function normalize(path) {
  const parts = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return '/' + parts.join('/')
}

function probableFile(path, kind) {
  if (/^-|[?*<>"`|$;=&{}]|\s(?:-|\/)/.test(path) || command.test(path)) return false
  const slash = path.indexOf('/')
  if (slash < 0) {
    if (/^(?:console\.log|(?:node|next|react|vue)\.js)$/i.test(path)) return false
    const dot = path.lastIndexOf('.')
    return fileName.test(path) || (dot > 0 && suffixes.has(path.slice(dot + 1).toLowerCase()))
  }
  if (kind === 'text' && path.slice(0, slash).includes(' ')) return false
  if (kind === 'code' && /^\.{0,2}\//.test(path)) return true
  const name = path.slice(path.lastIndexOf('/') + 1)
  return fileName.test(name) || /\.[\p{L}][\p{L}\d_-]{0,16}$/u.test(name)
}

export function parsePath(raw, directory, kind = 'text') {
  if (
    typeof raw !== 'string' ||
    !raw ||
    raw.length > 4096 ||
    raw !== raw.trim() ||
    unsafe.test(raw)
  )
    return null
  if (typeof directory !== 'string' || !directory.startsWith('/') || unsafe.test(directory))
    return null
  const uri = /^file:\/\/\//i.test(raw)
  const explicit = uri || kind === 'link'
  let target = uri ? raw.slice(7) : raw
  // Parse anchors before unescaping so that %23 stays part of the filename.
  const location = target.match(/(?:#L?(\d{1,9})(?:-L?\d+|[C:]\d+)?|:(\d{1,9})(?::\d+)?)$/i)
  const line = location ? Number(location[1] || location[2]) : 0
  if (location) target = target.slice(0, location.index)
  if (location?.[2] && !target.includes('/') && !probableFile(target, kind)) return null
  if (explicit) target = target.split('#', 1)[0]
  if (target.includes('?')) return null
  try {
    if (explicit || /%[a-f\d]{2}/i.test(target)) target = decodeURIComponent(target)
  } catch {
    return null
  }
  if (
    !target ||
    target !== target.trim() ||
    unsafe.test(target) ||
    /^(?:~|\/\/)|:|(?:^|\/)\.{0,2}$/.test(target) ||
    /^[^/]*@/.test(target) ||
    /^(?:localhost|[\w.-]+\.[a-z]{2,}|(?:\d+\.){3}\d+)\//i.test(target) ||
    /^[^/]+\.(?:com|org|cn|net|io|dev|ai|edu|gov|app|co)$/i.test(target)
  )
    return null
  if (!explicit && !probableFile(target, kind)) return null
  const root = normalize(directory).replace(/\/$/, '') + '/'
  const absolute = normalize(target.startsWith('/') ? target : root + target)
  if (absolute === root.slice(0, -1) || absolute === '/') return null
  const relative = absolute.startsWith(root) ? absolute.slice(root.length) : ''
  return {
    raw,
    path: relative || absolute,
    absolute,
    relative,
    line,
    image: /\.(?:png|jpe?g|gif|webp)$/i.test(absolute),
  }
}

// Tokenize URLs as a whole. Splitting on /, : or ? would turn a URL's tail
// into a plausible remote file and could cause an unintended preview request.
const words =
  /([("'\[`<]*(?!file:\/\/\/)(?:[a-z][\w+.-]*:(?!\d)|\/\/|[\w.-]+\.[a-z]{2,}\/)\S*)|[^\s,;，。！？、；：（）【】《》“”‘’「」]+/giu
// Only strip prose when a location word directly precedes a path marker.
// A first component such as 资料/ in 资料/报告.png is itself a directory.
const prefix =
  /^[\p{Script=Han}]{0,32}(?:到|在|至|位于|见|查看|参考|写入|路径为|路径是)(?=\.{0,2}\/|file:\/\/\/)/u
export function findPaths(text, directory) {
  const matches = []
  if (typeof text !== 'string' || command.test(text) || /^\$\s/.test(text)) return matches
  let pending
  for (const token of text.matchAll(words)) {
    if (token[1] || token[0].length > 4096) continue
    let left = token[0].match(/^[("'\[`<]*/)[0].length
    left += token[0].slice(left).match(prefix)?.[0].length || 0
    let right = token[0].length
    while (right > left && /[)"'\]`>.,;:!?]/.test(token[0][right - 1])) right--
    const raw = token[0].slice(left, right)
    if (!raw) continue
    let start = token.index + left
    const end = start + raw.length
    let file = parsePath(raw, directory)
    // An unfinished directory path or a quote can introduce a spaced name.
    if (
      pending &&
      end - pending.start < 512 &&
      /^ +$/.test(text.slice(pending.end, start)) &&
      !/^(?:[./~]|\w+:)/.test(raw)
    ) {
      const joined = text.slice(pending.start, end)
      const full = parsePath(joined, directory)
      if (full) {
        file = full
        start = pending.start
      } else if (!file && !/[:?@]/.test(raw)) {
        pending.end = end
        continue
      }
    }
    pending = null
    if (file) matches.push({ start, end, ...file })
    else if (
      (raw.includes('/') || /["'`“‘]/.test(text[start - 1])) &&
      !/[:?@]|^\/\/|^(?:image|application|text)\//.test(raw)
    )
      pending = { start, end }
  }
  return matches
}
