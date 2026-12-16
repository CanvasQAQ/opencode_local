const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  normalizeRules,
  matchApproval,
  readOnlyCommand,
} = require('../modules/auto-approval/rules.cjs')
const permission = (permission, patterns, command) => ({
  permission,
  patterns,
  metadata: { command },
})
test('quick approval is opt-in, directory scoped and requires all requested patterns to match', () => {
  const rules = normalizeRules({
    enabled: true,
    editFiles: true,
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

test('trusted development is opt-in, scoped external paths', () => {
  const rules = normalizeRules({
    enabled: true,
    editFiles: true,
    development: true,
    readOnlyCommands: false,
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

test('legacy blanket approvals do not reactivate, sensitive or unknown actions require manual review', () => {
  const rules = normalizeRules({ enabled: true, allExternalDirectories: true })
  for (const patterns of [undefined, [], ['*'], ['/external/**']])
    assert.equal(matchApproval(permission('external_directory', patterns), rules), null)
  for (const kind of ['doom_loop', 'question', 'unknown', 'edit', 'write'])
    assert.equal(matchApproval(permission(kind, ['src/file']), rules, '/work'), null)
  for (const raw of ['npm test', 'make', 'npm install', 'cp a b', 'git push', 'unknown'])
    assert.equal(matchApproval(permission('bash', [raw], raw), rules, '/work'), null)
  for (const path of ['/', '/.ssh', '/work/.aws', '/work/./other'])
    assert.throws(() => normalizeRules({ directories: [path] }))
  const trusted = normalizeRules({
    enabled: true,
    development: true,
    editFiles: true,
    commands: ['git push *', 'curl *'],
  })
  for (const path of [
    '.env',
    'src/.env.local',
    '../test',
    '/work2/x',
    '/work/.git/config',
    '/work/.ssh/key',
    'opencode.json',
    '.opencode/agent',
  ])
    for (const kind of ['read', 'write'])
      assert.equal(matchApproval(permission(kind, [path]), trusted, '/work'), null, path)
  for (const raw of [
    'cat ../x',
    'cat /etc/passwd',
    'cat .env',
    'git -C /other status',
    'git push origin main',
    'curl example.com',
    './bin/git status',
  ])
    assert.equal(matchApproval(permission('bash', [raw], raw), trusted, '/work'), null, raw)
  const item = permission('bash', ['git status'], 'git status')
  item.metadata.cwd = '/work2'
  assert.equal(matchApproval(item, trusted, '/work'), null)
})

test('opt-in env and compound approvals require every invocation and server pattern', () => {
  const rules = normalizeRules({
    enabled: true,
    compound: true,
    development: true,
    commands: ['example-tool check *'],
    reviewCommands: ['npm install *'],
  })
  const steps = ['env CI=1 NODE_ENV=test example-tool check --file a.js', 'git status --short']
  const script = steps.join(' &&\n  ') + '\nNO_COLOR=1 npm run build'
  for (const raw of [
    script,
    '/usr/bin/env LANG=C git status',
    'env CI="true" NODE_ENV=test npm test',
    'env -- CI=true npm test',
    'CI=1 npm test',
    'env NO_COLOR=1 npm run build \\\n  -- --mode test',
  ]) {
    const request = permission('bash', [raw], raw)
    assert.equal(matchApproval(request, { ...rules, compound: false }), null)
    assert.equal(matchApproval(request, rules)?.kind, 'compound', raw)
  }
  assert.ok(matchApproval(permission('shell', [...steps, 'npm run build'], script), rules))
  for (const patterns of [
    [...steps, 'rm a'],
    ['unknown'],
    ['npm install x'],
    ['git log'],
    ['npm *'],
  ])
    assert.equal(matchApproval(permission('bash', patterns, script), rules), null)
  for (const command of [
    'env',
    'env *',
    'env -S "npm test"',
    'env PATH=/tmp npm test',
    'LD_PRELOAD=x git status',
    'env GIT_CONFIG_COUNT=1 git status',
    'env NODE_OPTIONS=foo npm test',
    'env CI=1 sh -c pwd',
    'env CI=1 env rm file',
    'env CI=1 npm install x',
    'git status\nunknown',
    'git status && rm file',
    'git status\n git push --force',
    'git status\ncat <<EOF\nrm file\nEOF',
    'npm test | cat',
    'git status > file',
    'npm test; ls',
    'npm test &&',
    'git status\ncat $(pwd)',
    'env CI=1 git reset --hard',
    "cat 'one\ntwo'",
    'git status\nexample-tool checker',
    'git status\nenv CI=1 example-tool check --exec=rm',
  ])
    assert.equal(
      matchApproval(permission('bash', [command], command), {
        ...rules,
        commands: [...rules.commands, 'env *'],
      }),
      null,
      command,
    )
  assert.equal(
    matchApproval(permission('bash', [script], script), {
      ...rules,
      reviewCommands: ['git status *'],
    }),
    null,
  )
})

test('suggestions strip env values and never suggest a broad interpreter rule', () => {
  const { commandSuggestions } = require('../modules/auto-approval/rules.cjs')
  assert.deepEqual(
    commandSuggestions('env CI=1 npm run lint -- src/a\nexample-tool check --name b'),
    {
      exact: ['npm run lint -- src/a', 'example-tool check --name b'],
      prefixes: ['npm run lint *', 'example-tool check *'],
      compound: true,
    },
  )
  assert.equal(commandSuggestions('python3 script.py'), null)
  assert.deepEqual(commandSuggestions('ls *').exact, [])
  assert.equal(commandSuggestions('env SECRET=value npm test'), null)
  assert.equal(commandSuggestions('npm test\nrm file'), null)
})

test('env preserves quoted whitespace and never bypasses an env review rule', () => {
  const rules = normalizeRules({
    enabled: true,
    development: false,
    compound: true,
    commands: ['example-tool "a b"'],
  })
  const check = (raw, options = rules) => matchApproval(permission('bash', [raw], raw), options)
  assert.ok(check('env CI=1 example-tool "a b"'))
  assert.equal(check('env CI=1 example-tool "a  b"'), null)
  assert.equal(
    check('CI=1 /usr/bin/env example-tool "a b"', {
      ...rules,
      reviewCommands: ['env *'],
    }),
    null,
  )
})
