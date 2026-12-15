const { test } = require('node:test')
const assert = require('node:assert/strict')
const { normalizeRules, matchApproval, readOnlyCommand } = require('../desktop/approval-rules.cjs')
const permission = (permission, patterns, command) => ({
  permission,
  patterns,
  metadata: { command },
})
test('quick approval is opt-in, directory scoped and requires all requested patterns to match', () => {
  const rules = normalizeRules({ enabled: true, directories: ['/work/shared'] })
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
  assert.equal(matchApproval(permission('edit', ['/work/shared/a']), rules), null)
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
