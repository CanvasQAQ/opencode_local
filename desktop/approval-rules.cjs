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
  if (raw != null) {
    if (typeof raw !== 'string') return null
    const command = raw.trim()
    const words = parseCommand(command)
    if (requiresReview(words)) return null
    const canonical = words.join(' ')
    const simple = [words[0].split('/').pop(), ...words.slice(1)].join(' ')
    const variants = [command, canonical, simple]
    if (words[0].split('/').pop() === 'git') {
      const args = words.slice(1)
      while (args[0] === '-C' && args.length > 2) args.splice(0, 2)
      variants.push(['git', ...args].join(' '))
    }
    if (variants.some((c) => listed(rules.reviewCommands || [], c))) return null
    if (shell) {
      if (
        patterns.length > 1 ||
        patterns.some((p) => p !== command && requiresReview(parseCommand(p)))
      )
        return null
      if (listed(rules.commands, command)) return { kind: 'command', label: command }
      if (rules.readOnlyCommands && readOnlyCommand(command))
        return { kind: 'readOnly', label: command }
      if (rules.development && developmentCommand(words))
        return { kind: 'development', label: command }
      return null
    }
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
module.exports = { normalizeRules, matchApproval, directoryRoot, readOnlyCommand }
