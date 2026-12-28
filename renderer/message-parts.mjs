// Legacy providers sometimes wrap an initial reasoning block in plain text.
// Only recognize the leading envelope; never search/replace tags in the answer.
const opening = /^(?:[ \t]*\r?\n)* {0,3}<think>/i
const markers = /^ {0,3}(`{3,}|~{3,})(.*)$|\\[\\`<]|`+|<\/think>/gim

export function messageText(visible, cli, limit) {
  return visible
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text.slice(0, limit))
    .join(cli?.includesEarlierText ? '' : '\n')
    .slice(0, limit)
}

function closingIndex(body) {
  let fence = '',
    ticks = ''
  for (const match of body.matchAll(markers)) {
    const [token, run, rest] = match
    if (fence) {
      if (run?.startsWith(fence) && !rest.trim()) fence = ''
    } else if (run) {
      fence = run
    } else if (token.startsWith('`')) {
      if (!ticks || ticks === token) ticks = ticks ? '' : token
    } else if (!ticks && token.startsWith('<')) {
      const start = body.lastIndexOf('\n', match.index - 1) + 1
      if (!/^(?: {4}|\t| {0,3}>)/.test(body.slice(start, match.index))) return match.index
    }
  }
  return -1
}

// Keep the server parts intact for editing. Rendering and Markdown copy share
// this view, so synthetic prompts and private metadata never become copy text.
export function messageParts(parts, user, complete) {
  const visible = parts.filter((p) => !p.ignored && !p.synthetic)
  if (user) return visible
  const result = []
  for (let i = 0; i < visible.length; i++) {
    const part = visible[i]
    if (
      !['text', 'reasoning'].includes(part.type) ||
      !/^\s*</.test(part.text) ||
      visible[i - 1]?.type === part.type
    ) {
      result.push(part)
      continue
    }
    // SSE deltas normally update a single part. Some providers also split
    // the delimiter itself over successive parts of the same type.
    let last = i
    while (visible[last + 1]?.type === part.type) last++
    const source = visible
      .slice(i, last + 1)
      .map((p) => p.text)
      .join('')
    const prefix = opening.exec(source)
    const live = !complete && last === visible.length - 1 && !visible[last].time?.end
    if (!prefix) {
      if (!live || !'<think>'.startsWith(source.trimStart().toLowerCase())) result.push(part)
      else i = last
      continue
    }
    const body = source.slice(prefix[0].length)
    const end = closingIndex(body)
    if (end < 0 && !live) {
      result.push(part)
      continue
    }
    let thought = body
    let answer = ''
    if (end < 0) {
      const pending = body.lastIndexOf('<')
      if (pending >= 0 && '</think>'.startsWith(body.slice(pending).toLowerCase()))
        thought = body.slice(0, pending)
      i = last
    } else {
      thought = body.slice(0, end)
      // Leave subsequent Markdown parts (and their paragraph boundaries) intact.
      let offset = prefix[0].length + end + '</think>'.length
      while (i < last && offset > (visible[i].text?.length ?? 0))
        offset -= visible[i++].text?.length ?? 0
      answer = visible[i].text.slice(offset)
    }
    // Never promote any portion of a structured reasoning part to answer text.
    result.push({
      ...part,
      type: 'reasoning',
      time: part.type === 'reasoning' ? part.time : undefined,
      text: part.type === 'reasoning' ? thought + answer : thought,
      closed: end >= 0,
    })
    if (part.type === 'text' && answer.trim()) {
      result.push({
        ...part,
        id: part.id + '-answer',
        text: answer.replace(/^(?:\r?\n)+/, ''),
      })
    }
  }
  return result
}
