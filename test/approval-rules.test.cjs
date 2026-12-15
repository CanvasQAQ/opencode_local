const { test } = require('node:test')
const assert = require('node:assert/strict')
const { normalizeRules, matchApproval, readOnlyCommand } = require('../desktop/approval-rules.cjs')
const permission = (permission, patterns, command) => ({
  permission,
  patterns,
  metadata: { command },
})
test('quick approval is opt-in, directory scoped and requires all requested patterns to match', () => {
  const rules = normalizeRules({
    enabled: true,
    allExternalDirectories: false,
    directories: ['/work/shared'],
  })
  assert.equal(
    matchApproval(permission('external_directory', ['/work/shared/src/**']), normalizeRules()),
    null,
  )
  assert.ok(
    matchApproval(permission('external_directory', ['/work/shared/**', '/work/shared/src']), rules),
  )
  for (const patterns of [
    [],
    ['/work/shared-other/**'],
    ['/work/shared/../private'],
    ['/other'],
    ['/work/shared/**', '/other'],
    ['*'],
  ])
    assert.equal(matchApproval(permission('external_directory', patterns), rules), null)
  assert.ok(matchApproval(permission('edit', ['/work/shared/a']), rules))
  assert.equal(
    matchApproval({ ...permission('external_directory', ['/work/shared']), questions: [] }, rules),
    null,
  )
})
test('query command rules do not accept shell composition, substitutions or write options', () => {
  const rules = normalizeRules({ enabled: true, readOnlyCommands: true })
  for (const command of [
    'pwd',
    'ls -la',
    'git status --short',
    'git diff --stat',
    'git log --oneline -5',
    'git branch --show-current',
  ])
    assert.ok(matchApproval(permission('bash', [command], command), rules), command)
  for (const command of [
    'git status; echo more',
    'git status && echo more',
    'git diff --ext-diff',
    'git diff --output=file',
    'git log --output=file',
    'git branch new',
    'git -c alias.status=x status',
    'ls $(echo more)',
    'pwd\necho more',
    'ls /etc',
    'cat file',
  ])
    assert.equal(readOnlyCommand(command), false, command)
  assert.equal(matchApproval(permission('bash', ['git *']), rules), null)
})
test('custom commands match the entire command and validate stored settings', () => {
  const rules = normalizeRules({ enabled: true, commands: ['npm run lint', 'npm run lint'] })
  assert.equal(rules.commands.length, 1)
  assert.ok(matchApproval(permission('bash', [], 'npm run lint'), rules))
  assert.equal(matchApproval(permission('bash', [], 'npm run lint && echo more'), rules), null)
  assert.throws(() => normalizeRules({ commands: ['pwd\necho more'] }))
  assert.throws(() => normalizeRules({ directories: ['relative'] }))
  assert.throws(() => normalizeRules({ directories: ['/work/../etc'] }))
})

test('development defaults and opt out, scoped external paths', () => {
  const rules = normalizeRules({
    enabled: true,
    allExternalDirectories: false,
    directories: ['/shared', '/more'],
  })
  for (const command of [
    'rg "foo bar" src',
    'cat README.md',
    'git -C src log --oneline',
    'git diff HEAD',
    'make -j4',
    'npm ci',
    'npm run build',
    'pnpm test',
    'python3 -m pytest',
    'pip install -r requirements.txt',
    'mkdir -p src',
    'touch test.txt',
    'cargo test',
    'go test ./...',
  ]) {
    const request = permission('bash', [command], command)
    assert.ok(matchApproval(request, rules), command)
    assert.equal(matchApproval(request, { ...rules, development: false }), null)
  }
  for (const kind of ['read', 'write', 'edit', 'grep', 'glob', 'list', 'apply_patch']) {
    assert.ok(matchApproval(permission(kind, ['/work/a']), rules, '/work'))
    assert.equal(matchApproval(permission(kind, ['/other/a']), rules, '/work'), null)
  }
  assert.ok(matchApproval(permission('external_directory', ['/shared/a/**', '/more/**']), rules))
  assert.equal(
    matchApproval(permission('external_directory', ['/shared/**'], 'rm -rf x'), rules),
    null,
  )
})
test('manual review wins over exact matches, prefixes and development defaults', () => {
  const commands = [
    'rm -rf ./build',
    '/bin/rm -fr build',
    'mkfs.ext4 /dev/example',
    'chmod 777 a',
    'chown root file',
    'systemctl stop demo',
    'git reset --hard',
    'git clean -fd',
    'git push -f',
    'git push --force-with-lease',
    'git push origin +main',
    'git -C foo reset --hard',
    'find . -delete',
    'npm test && echo more',
    'npm test | cat',
    'npm run $(name)',
    'npm test',
    '/usr/bin/npm test',
    'npm   test',
    "npm 'test'",
    'git diff --stat',
    'npm run lint',
    "cat 'missing",
  ]
  const rules = normalizeRules({
    enabled: true,
    commands,
    reviewCommands: ['npm test', 'git diff *', 'npm run lint'],
  })
  for (const c of commands) assert.equal(matchApproval(permission('shell', [c], c), rules), null, c)
  assert.ok(
    matchApproval(permission('bash', [], 'custom ok'), { ...rules, commands: ['custom *'] }),
  )
})

test('all external directory prompts default to once without widening separate command or file rules', () => {
  for (const directories of [[], ['/previous']]) {
    const rules = normalizeRules({ enabled: true, directories, development: false })
    assert.equal(rules.allExternalDirectories, true)
    for (const patterns of [
      undefined,
      [],
      ['*'],
      ['/other/**', '../another'],
      ['/path with spaces/*'],
    ]) {
      const request = permission('external_directory', patterns)
      assert.equal(matchApproval(request, rules).kind, 'directory')
      assert.equal(matchApproval(request, { ...rules, enabled: false }), null)
      assert.equal(matchApproval({ ...request, questions: [] }, rules), null)
    }
    assert.equal(matchApproval(permission('bash', [], 'git reset --hard'), rules), null)
    assert.equal(matchApproval(permission('write', ['/other/a']), rules), null)
  }
})
