'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createPlugins } = require('../desktop/plugins.cjs')
const policy = require('../modules/personal-approval/policy.cjs')
const { requiresReview } = require('../modules/personal-approval/deletions.cjs')
const { startApproval } = require('../modules/auto-approval/runner.cjs')
const rules = { enabled: true }

test('personal approval is opt-in and can be replaced by the regular package', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-package-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const build = (...args) => {
    const cli = path.resolve(__dirname, '../scripts/build-plugin.cjs')
    execFileSync(process.execPath, [cli, ...args], { cwd })
  }
  const out = path.join(cwd, 'dist/plugins')
  const regular =
    'quick-approval-' +
    require('../modules/auto-approval/manifest.json').version +
    '.chamber-plugin'
  const personal =
    'personal-approval-' +
    require('../modules/personal-approval/manifest.json').version +
    '.chamber-plugin'
  build()
  assert.deepEqual(fs.readdirSync(out), [regular])
  build('personal-approval')
  const plugin = createPlugins(cwd)
  for (const name of [regular, personal, regular]) {
    const bytes = fs.readFileSync(path.join(out, name))
    const list = await plugin.manage(
      { action: 'install', bytes },
      { showMessageBox: async () => ({ response: 1 }) },
    )
    assert.equal(list.length, 1)
    assert.equal(list[0].id, 'permission-review')
    assert.equal(list[0].name, name === personal ? '直接批准（自用）' : '快速批准')
    assert.equal(list[0].enabled, true)
  }
})

test('force and recursive removals in compound commands remain manual', () => {
  for (const command of [
    'rm -f a',
    'rm -R directory',
    'rm -r -f -- build',
    'rm --force file',
    'rm --recursive directory',
    'cd project && /bin/rm -fr build || echo failed',
    'pwd; sudo -u user env VAR=1 /usr/bin/rm -rf tmp | cat',
    'printf "abc" | xargs -0 rm -f',
    'if test -e a; then command rm -vfi a; fi',
    'echo ok\nrm -f a\nls',
    'find . -name "*.log" -exec rm -f {} +',
    'find . -name "*.log" -delete',
    'git -C project clean -fdx',
    'git rm -f tracked',
    'sh -c "pwd && rm -rf tmp"',
    "bash -lc 'cd build; rm --force file'",
    "ssh -p 22 server 'rm -rf tmp'",
    "trap 'rm -f tmp' EXIT",
    "docker exec build sh -c 'rm -rf build'",
    'docker compose exec web rm -f build.log',
    'kubectl exec pod -- rm -rf build',
    'echo "$(rm -f tmp)"',
    'echo `rm -f a`',
    '(rm -fr a) & wait',
    'r"m" "-rf" a',
    'rm ' + '\\' + '\n  -rf dir',
    'Remove-Item -LiteralPath cache -Force -Recurse',
    'cmd /c del /f file',
  ])
    assert.equal(requiresReview(command), true, command)
})

test('ordinary commands, literal examples and file names do not trigger review', () => {
  for (const command of [
    'cd /tmp && npm run build | tee log; cat log || exit 1',
    'export A=1\ngit diff | grep "foo" && ls -la',
    'sudo env X=1 python3 -c "print(1)"',
    'git status; git clean -nfd',
    'git rm --cached -r build',
    'git reset --hard',
    'rm old.log',
    'rm -- -rf',
    'rm -i old.log && curl -fsSL https://example.test',
    'printf "rm -rf tmp"',
    "echo '$(rm -f tmp)'",
    "rg -n 'rm -rf' .",
    'ls # rm -f a',
    'cat /tmp/rm.log -f',
    'bash -lc "npm test && ls"',
    'printf "%s" "$(ls -la)"',
  ])
    assert.equal(requiresReview(command), false, command)
})

test('permissions default to one approval regardless of category, directory or regular rules', () => {
  for (const permission of [
    'read',
    'edit',
    'write',
    'apply_patch',
    'external_directory',
    'task',
    'webfetch',
    'doom_loop',
    'skill',
    'unknown_permission',
  ]) {
    assert.ok(policy.matchApproval({ permission, patterns: ['/elsewhere/**'] }, rules))
    assert.ok(policy.matchApproval({ permission, patterns: [] }, rules))
  }
  for (const permission of ['bash', 'SHELL', 'shell_command']) {
    const item = { permission, patterns: ['which node', 'npm test'] }
    assert.ok(policy.matchApproval(item, rules))
    assert.equal(policy.matchApproval({ ...item, patterns: ['pwd', 'rm -f tmp'] }, rules), null)
    for (const key of ['command', 'cmd', 'script']) {
      const metadata = { [key]: 'pwd && rm -rf tmp' }
      assert.equal(policy.matchApproval({ ...item, metadata }, rules), null)
    }
  }
  assert.equal(policy.matchApproval({ permission: 'read', questions: [] }, rules), null)
  assert.equal(policy.matchApproval({ permission: 'read' }, { enabled: false }), null)
  assert.equal(policy.matchApproval({ permission: 'bash', patterns: ['*'] }, rules), null)
  assert.equal(
    policy.matchApproval(
      {
        permission: 'doom_loop',
        metadata: { input: { command: 'rm -rf build' } },
      },
      rules,
    ),
    null,
  )
})

test('uncached requests check the actual running tool before approving access or shell commands', async () => {
  for (const [permission, tool, command, approved] of [
    ['bash', 'bash', 'cd dir && npm run test | cat', true],
    ['shell_command', 'shell_command', 'pwd && rm -f log', false],
    ['bash', 'bash', 'rm -rf build', false],
    ['external_directory', 'bash', 'cd /tmp && rm -rf build', false],
    ['external_directory', 'bash', 'cat /tmp/file', true],
    ['external_directory', 'read', undefined, true],
    ['bash', 'read', undefined, false],
  ]) {
    const item = {
      id: 'p',
      sessionID: 's',
      permission,
      patterns: ['pwd'],
      tool: { messageID: 'm', callID: 'c' },
      metadata: {},
    }
    const part = {
      ...item.tool,
      type: 'tool',
      sessionID: 's',
      tool,
      state: { status: 'running', input: { command } },
    }
    const posts = []
    const job = startApproval({
      policy,
      item,
      rules,
      directory: '/work',
      attempts: new Map(),
      api: async (path, request) => {
        if (path === '/permission') return [item]
        if (path === '/session/s/message/m')
          return { info: { role: 'assistant', id: 'm', sessionID: 's' }, parts: [part] }
        posts.push([path, request.body])
        return true
      },
      record() {},
      reconcile() {},
      update() {},
      delay: async () => {},
    })
    await job.promise
    assert.deepEqual(posts, approved ? [['/permission/p/reply', { reply: 'once' }]] : [])
  }
})
