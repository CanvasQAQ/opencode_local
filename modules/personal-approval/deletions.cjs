'use strict'

// Inspect shell text only. Never expand variables or run the user's command.
const wrappers = new Set(
  'sudo doas env command exec nohup nice ionice time timeout busybox xargs parallel setsid stdbuf cmd'.split(
    ' ',
  ),
)
const control = /^(?:if|then|elif|else|while|until|do|!|\{)$/
const shell = /^(?:bash|sh|zsh|ksh|dash|ash|fish|pwsh|powershell)$/
const base = (word) =>
  word
    .split('/')
    .pop()
    .replace(/\.exe$/i, '')
    .toLowerCase()

function deletes(words, depth) {
  let wrapped = false
  for (let i = 0; i < words.length; i++) {
    if (control.test(words[i]) || /^\w+=/.test(words[i])) continue
    const name = base(words[i])
    if (wrappers.has(name)) {
      wrapped = true
      continue
    }
    if (['docker', 'podman', 'kubectl'].includes(name)) {
      const exec = words.indexOf('exec', i + 1)
      if (exec < 0) return false
      i = exec
      wrapped = true
      continue
    }
    if (name === 'find') {
      if (words.includes('-delete', i + 1)) return true
      wrapped = true
      continue
    }
    if (name === 'git') {
      let j = i + 1
      while (words[j]?.startsWith('-')) j += ['-C', '-c'].includes(words[j]) ? 2 : 1
      const flags = options(words, j)
      if (words[j] === 'rm') return !flags.includes('--cached') && forced(flags)
      return (
        words[j] === 'clean' &&
        flags.some((f) => /^-[^-]*f|^--force$/.test(f)) &&
        !flags.some((f) => /^-[^-]*n|^--dry-run$/.test(f))
      )
    }
    if (name === 'rm' || name === 'grm') return forced(options(words, i))
    if (name === 'remove-item') return options(words, i).some((f) => /^-(force|recurse)$/i.test(f))
    if (name === 'del' || name === 'rd' || name === 'rmdir')
      return options(words, i).some((flag) => /^\/[fs]$/i.test(flag))
    if (shell.test(name)) {
      const flag = words.findIndex((w, n) => n > i && /^(?:-[a-z]*c[a-z]*|-command)$/i.test(w))
      if (flag < 0) return false
      const command =
        name === 'powershell' || name === 'pwsh'
          ? words.slice(flag + 1).join(' ')
          : words[flag + 1] || ''
      return requiresReview(command, depth + 1)
    }
    if (name === 'trap')
      return requiresReview(words[i + (words[i + 1] === '--' ? 2 : 1)] || '', depth + 1)
    if (name === 'eval') return requiresReview(words.slice(i + 1).join(' '), depth + 1)
    if (name === 'ssh') {
      let host = i + 1
      while (words[host]?.startsWith('-'))
        host += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(words[host]) ? 2 : 1
      return requiresReview(words.slice(host + 1).join(' '), depth + 1)
    }
    // A wrapper can take options, environment assignments and their values
    // before its executable. An ordinary program's arguments are just data.
    if (!wrapped) return false
  }
  return false
}

function forced(flags) {
  return flags.some((flag) => /^-[a-zA-Z]*[frR]|^--(?:force|recursive)$/.test(flag))
}

function options(words, index) {
  const end = words.indexOf('--', index + 1)
  return words.slice(index + 1, end < 0 ? undefined : end)
}

// Split only at live operators. Quoted text is data, except for command
// substitutions and explicit interpreter arguments such as bash -lc '...'.
function requiresReview(text, depth = 0) {
  if (depth > 12) return true
  const stack = []
  let words = [],
    word = '',
    quote = ''
  const flush = () => {
    if (word) words.push(word)
    word = ''
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote === "'") {
      if (c === "'") quote = ''
      else word += c
    } else if (c === '\\') {
      const next = text[++i]
      if (next && next !== '\n') word += next
    } else if (c === quote) {
      quote = ''
    } else if (c === '"' || (!quote && c === "'")) {
      quote = c
    } else if (!quote && stack.at(-1)?.end === c) {
      flush()
      if (deletes(words, depth)) return true
      ;({ quote, word, words } = stack.pop())
    } else if (c === '\x60' || (c === '(' && (!quote || text[i - 1] === '$'))) {
      stack.push({ quote, word, words, end: c === '(' ? ')' : c })
      words = []
      word = quote = ''
    } else if (quote) {
      word += c
    } else if (c === '#' && !word) {
      const newline = text.indexOf('\n', i)
      i = newline === -1 ? text.length : newline - 1
    } else if (';|&\n)'.includes(c)) {
      flush()
      if (deletes(words, depth)) return true
      words = []
    } else if (/[\s<>]/.test(c)) {
      flush()
    } else {
      word += c
    }
  }
  flush()
  return deletes(words, depth)
}

module.exports = { requiresReview }
