'use strict'

function directoryRoot(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\x00-\x1f\x7f]/.test(value))
    return null
  const root = value.replace(/\/(?:\*\*|\*)$/, '').replace(/\/+$/, '') || '/'
  if (root.split('/').some((p) => p === '.' || p === '..' || /[*?\[\]{}]/.test(p))) return null
  return root
}
function normalizeRules(value = {}) {
  const lines = (items) => {
    if (!Array.isArray(items) || items.length > 100) throw Error('批准规则最多填写 100 项')
    return [
      ...new Set(
        items.map((v) => {
          if (typeof v !== 'string' || !v.trim() || v.length > 4096 || /[\x00-\x1f\x7f]/.test(v))
            throw Error('批准规则格式无效')
          return v.trim()
        }),
      ),
    ]
  }
  const directories = lines(value.directories || [])
  if (directories.some((d) => !directoryRoot(d))) throw Error('请填写目录绝对路径')
  return {
    enabled: value.enabled === true,
    development: value.development !== false,
    compound: value.compound === true,
    allExternalDirectories: value.allExternalDirectories !== false,
    reviewCommands: lines(value.reviewCommands || []),
    readOnlyCommands: value.readOnlyCommands === true,
    directories: directories.map(directoryRoot),
    commands: lines(value.commands || []),
  }
}
function readOnlyCommand(command) {
  if (typeof command !== 'string' || /[\r\n;&|<>$`\\(){}*?\[\]~]/.test(command)) return false
  const words = command.trim().split(/\s+/)
  if (words[0] === 'pwd')
    return words.length === 1 || (words.length === 2 && /^-[LP]$/.test(words[1]))
  if (words[0] === 'ls') return words.slice(1).every((w) => /^-[lahAdF1]+$/.test(w))
  if (words[0] !== 'git') return false
  const options = {
    status: /^(?:--short|--branch|--porcelain(?:=v[12])?|-s|-b)$/,
    diff: /^(?:--stat|--name-only|--name-status|--cached|--staged|--no-ext-diff|--no-textconv)$/,
    log: /^(?:--oneline|--graph|--decorate|--all|-\d{1,3}|--max-count=\d{1,3})$/,
    branch: /^(?:--show-current|--list|-a|-r)$/,
  }
  return Object.hasOwn(options, words[1]) && words.slice(2).every((w) => options[words[1]].test(w))
}
// Recognize a single simple invocation. This is a convenience preset, not a
// sandbox: a package script, alias or build target can run arbitrary code.
function parseCommand(command) {
  if (typeof command !== 'string' || !command || /[\x00-\x1f\x7f;&|<>$`\\(){}]/.test(command))
    return null
  const tokens = command.match(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/g)
  if (!tokens || tokens.join('').replace(/\s/g, '') !== command.replace(/\s/g, '')) return null
  return tokens.map((w) => w.replace(/'([^']*)'|"([^"]*)"/g, (_, a, b) => a ?? b))
}
const dangerous =
  /^(?:sudo|doas|su|rm|rmdir|unlink|shred|dd|mkfs(?:\..+)?|mke2fs|fdisk|sfdisk|parted|wipefs|blkdiscard|mount|umount|chmod|chown|chgrp|setfacl|setcap|systemctl|service|shutdown|reboot|poweroff|halt|kill|killall|pkill|eval|exec|sh|bash|zsh|dash|fish|xargs)$/
function requiresReview(words) {
  if (!words?.length) return true
  const names = words.map((w) => w.split('/').pop())
  if (dangerous.test(names[0])) return true
  if (names.some((n) => ['reset', 'clean', 'push'].includes(n)) && names.includes('git')) {
    if (names.includes('clean') || names.includes('reset')) return true
    if (words.some((w) => /^\+|^--force|^--mirror|^--delete|^-[^-]*[fd]/.test(w))) return true
  }
  return (
    words.some((w) =>
      /^(?:-exec(?:dir)?|-ok(?:dir)?|-delete|--pre(?:=|$)|--exec(?:=|$)|--ext-diff|--output(?:=|$))/.test(
        w,
      ),
    ) || names.slice(1).some((n) => dangerous.test(n))
  )
}
const common = new Set(
  (
    'pwd ls tree cat head tail wc stat file du df sort uniq cut grep egrep fgrep rg ag fd find which whereis diff cmp basename dirname realpath readlink touch mkdir cp mv ' +
    'make gmake cmake ninja meson gcc g++ clang clang++ javac tsc eslint prettier pytest vitest jest mvn mvnw gradle gradlew dotnet'
  ).split(' '),
)
const tasks = {
  git: 'status diff log show branch rev-parse ls-files ls-tree grep blame describe remote shortlog tag rev-list name-rev merge-base cat-file',
  npm: 'install i ci uninstall update run test t build list ls view outdated audit pack',
  yarn: 'install add remove upgrade run test build lint typecheck list why',
  pnpm: 'install i add remove update run test build lint typecheck list why',
  bun: 'install add remove run test build',
  pip: 'install list show freeze check',
  pip3: 'install list show freeze check',
  uv: 'sync add remove lock pip build tree',
  cargo: 'build test check fmt clippy run bench doc fetch update',
  go: 'build test vet fmt list mod get generate',
  rustup: 'show check',
}
function developmentCommand([program, ...args]) {
  let name = program.split('/').pop()
  if (common.has(name)) return true
  if (/^python(?:3(?:\.\d+)?)?$/.test(name) && args[0] === '-m') {
    if (['pytest', 'unittest', 'compileall', 'py_compile', 'build'].includes(args[1])) return true
    if (args[1] !== 'pip') return false
    name = 'pip'
    args = args.slice(2)
  }
  if (name === 'git') {
    while (args[0] === '-C' && args.length > 2) args = args.slice(2)
    if (args[0] === 'branch' || args[0] === 'tag')
      return args
        .slice(1)
        .every((w) => /^(?:--list|--show-current|--all|--remotes|--verbose|-[arvl]+)$/.test(w))
    if (args[0] === 'remote')
      return args.length === 1 || ['-v', 'show', 'get-url'].includes(args[1])
  }
  return Object.hasOwn(tasks, name) && tasks[name].split(' ').includes(args[0])
}
function listed(list, command) {
  return list.some((rule) =>
    rule.endsWith(' *')
      ? command === rule.slice(0, -2) || command.startsWith(rule.slice(0, -1))
      : command === rule,
  )
}
// Only strip a small set of inert settings. Shell startup, search paths, loaders,
// Git configuration and env's option language must never become transparent.
const setting =
  /^(?:CI|NO_COLOR|FORCE_COLOR|TERM|COLORTERM|LANG|LC_ALL|LC_CTYPE|LC_MESSAGES|TZ|NODE_ENV|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|PYTHONUTF8|CARGO_TERM_COLOR|RUST_BACKTRACE|CMAKE_BUILD_TYPE|OMP_NUM_THREADS)=(['"]?)[a-zA-Z0-9_./:@,+-]*\1$/
const basename = (value) => value.split('/').pop()

function invocation(source) {
  let command = source.trim()
  const tokens = [...command.matchAll(/[^ ]+/g)]
  let i = 0
  while (setting.test(tokens[i]?.[0])) i++
  const env = ['env', '/usr/bin/env', '/bin/env'].includes(tokens[i]?.[0])
  if (env) {
    i++
    if (tokens[i]?.[0] === '--') i++
    while (setting.test(tokens[i]?.[0])) i++
  }
  if (!tokens[i]) return null
  const wrapped = i > 0
  if (wrapped) command = command.slice(tokens[i].index)
  const words = parseCommand(command)
  if (!words?.length || !/^[a-zA-Z0-9_./+@-]+$/.test(words[0]) || words[0].startsWith('-'))
    return null
  const program = basename(words[0])
  if (!program || program === 'env' || requiresReview(words)) return null
  const variants = [source.trim(), command, words.join(' '), [program, ...words.slice(1)].join(' ')]
  if (env) variants.push('env ' + command)
  if (program === 'git') {
    const args = words.slice(1)
    while (args[0] === '-C' && args.length > 2) args.splice(0, 2)
    variants.push(['git', ...args].join(' '))
  }
  return { command, words, variants, wrapped }
}

// Deliberately accept a small shell subset. Each segment must independently
// parse, including balanced quotes. Never evaluate or expand any shell text.
function commandSteps(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 32768 || /[\r#]/.test(raw)) return null
  const joined = raw.trim().replace(/(?<= )\\\n */g, '')
  if (/\\/.test(joined)) return null
  const segments = joined.split(/&&[ \t\n]*|\n+/)
  if (segments.length > 100) return null
  const steps = segments.map(invocation)
  if (steps.some((step) => !step)) return null
  return steps
}

function matchesStep(step, rules) {
  const { command, words, variants } = step
  if (variants.some((v) => listed(rules.reviewCommands || [], v))) return null
  if (listed(rules.commands, command)) return 'command'
  if (rules.readOnlyCommands && readOnlyCommand(command)) return 'readOnly'
  if (rules.development && developmentCommand(words)) return 'development'
  return null
}

function shellApproval(raw, patterns, rules) {
  const steps = commandSteps(raw)
  if (!steps || listed(rules.reviewCommands || [], raw.trim())) return null
  const grouped =
    steps.length > 1 || steps[0].wrapped || raw.trim().includes('\n') || patterns.length > 1
  if (grouped && !rules.compound) return null
  const kinds = steps.map((step) => matchesStep(step, rules))
  if (kinds.some((kind) => !kind)) return null
  for (const pattern of patterns) {
    if (pattern === raw) continue
    const parts = commandSteps(pattern)
    if (
      !parts ||
      parts.some(
        (part) => !matchesStep(part, rules) || !steps.some((s) => s.command === part.command),
      )
    )
      return null
  }
  return { kind: grouped ? 'compound' : kinds[0], label: steps.map((s) => s.command).join(' · ') }
}

// Offer literal, token-bounded prefixes. Avoid suggesting unrestricted
// interpreters or forwarding tools, and never persist env assignments.
function commandSuggestions(raw) {
  const steps = commandSteps(raw)
  if (!steps) return null
  const prefixes = new Set()
  for (const { command, words } of steps) {
    const first = basename(words[0])
    const sub = words[1]
    let length = 1
    if (
      /^(?:python[\d.]*|node|ruby|perl|php|deno|lua|npx|ssh|docker|kubectl|command|time|timeout|nice|busybox)$/.test(
        first,
      )
    ) {
      if (
        !/^python[\d.]*$/.test(first) ||
        sub !== '-m' ||
        !/^(pytest|unittest|pip)$/.test(words[2])
      )
        continue
      length = 3
    } else if (sub && /^[a-zA-Z][\w-]*$/.test(sub) && !common.has(first)) {
      length = sub === 'run' && /^[a-zA-Z][\w:-]*$/.test(words[2] || '') ? 3 : 2
    } else if (Object.hasOwn(tasks, first)) continue
    const prefix = words.slice(0, length).join(' ')
    if (command === prefix || command.startsWith(prefix + ' ')) prefixes.add(prefix + ' *')
  }
  return {
    exact: [...new Set(steps.map((s) => s.command).filter((c) => !c.endsWith(' *')))],
    prefixes: [...prefixes],
    compound: steps.length > 1 || steps[0].wrapped || raw.trim().includes('\n'),
  }
}

function within(root, path) {
  return root === '/' || path === root || path.startsWith(root + '/')
}
function matchApproval(item, rules, directory) {
  if (!rules?.enabled || item.questions) return null
  const patterns = Array.isArray(item.patterns) ? item.patterns : []
  if (item.permission === 'external_directory' && rules.allExternalDirectories !== false)
    return { kind: 'directory', label: patterns.join(', ') || '全部外部目录' }
  const shell = ['bash', 'shell'].includes(item.permission)
  const raw =
    item.metadata?.command ??
    (shell && patterns.length === 1 && !/[*?\[\]]/.test(patterns[0]) ? patterns[0] : null)
  if (shell) return shellApproval(raw, patterns, rules)
  if (raw != null) {
    const step = typeof raw === 'string' && invocation(raw)
    if (!step || step.variants.some((c) => listed(rules.reviewCommands || [], c))) return null
  }
  if (!patterns.length) return null
  if (item.permission === 'external_directory') {
    const roots = patterns.map(directoryRoot)
    if (!roots.every((path) => path && rules.directories.some((root) => within(root, path))))
      return null
    return { kind: 'directory', label: roots.join(', ') }
  }
  if (
    !rules.development ||
    !['read', 'list', 'glob', 'grep', 'search', 'edit', 'write', 'create', 'apply_patch'].includes(
      item.permission,
    )
  )
    return null
  if (
    !patterns.every((p) => {
      if (typeof p !== 'string' || !p || p.split('/').includes('..') || /[\x00-\x1f]/.test(p))
        return false
      return (
        !p.startsWith('/') ||
        [directory, ...rules.directories].some((root) => root && within(root, p))
      )
    })
  )
    return null
  return { kind: 'file', label: patterns.join(', ') }
}
module.exports = {
  commandSuggestions,
  normalizeRules,
  matchApproval,
  directoryRoot,
  readOnlyCommand,
}
