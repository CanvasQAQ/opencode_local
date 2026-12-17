'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { pluginInput, pluginResult, maxReply } = require('../desktop/remote-files.cjs')
const { SshConnection } = require('../desktop/ssh.cjs')

const python = { skip: process.platform === 'win32' || !!spawnSync('python3', ['-V']).error }
const hash = (text) => createHash('sha256').update(text).digest('hex')
const empty = { hash: null, writable: true, header: null }

function fixture(t, prelude = '') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-plugin-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const directory = path.join(root, "远端 'proj' $(false)")
  const config = path.join(directory, '.opencode')
  const plugins = path.join(config, 'plugins')
  const file = path.join(plugins, 'chamber-test.js')
  fs.mkdirSync(directory)
  const run = (action, expected, source, revision) => {
    const request = { directory, id: 'test', action, source, expected, revision }
    const result = spawnSync('python3', ['-I', '-'], {
      cwd: directory,
      env: { ...process.env, LC_ALL: 'C' },
      input: prelude + pluginInput(request),
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.ifError(result.error)
    return pluginResult(result.status, result.stdout, request)
  }
  return { root, directory, config, plugins, file, run }
}

test('plugin requests are bounded and require explicit file preconditions', async () => {
  const request = { directory: '/tmp/project', id: 'test', action: 'check' }
  for (const directory of ['', 'foo', '/tmp/../x', '/tmp/.', '//tmp', '/tmp/', '/x\n', '/x\0'])
    assert.throws(() => pluginInput({ ...request, directory }), /路径/)
  for (const id of ['../', 'hello/there', '../index.js', 'x\n', 'constructor'])
    assert.throws(() => pluginInput({ ...request, id }), /标识/)
  for (const extra of [
    { action: 'execute' },
    { action: 'remove' },
    { action: 'remove', expected: null },
    { action: 'install', source: 'text' },
    { action: 'install', source: '', expected: null },
    { action: 'install', source: 'ok', expected: null, revision: '0123456789ABCDEF' },
    { action: 'install', source: 'ok', expected: null, revision: '../not-a-version' },
    { action: 'install', source: 'text', expected: 'not-a-hash' },
    { action: 'install', source: '界'.repeat(700000), expected: null },
  ])
    assert.throws(() => pluginInput({ ...request, ...extra }), /操作无效/)
  await assert.rejects(new SshConnection().pluginFile(request), /连接/)
})

test('plugin file responses validate status, shape, size and installed digest', () => {
  const check = { action: 'check' }
  for (const output of [
    'not json',
    ' '.repeat(maxReply) + JSON.stringify(empty),
    JSON.stringify({ ...empty, hash: 'invalid' }),
    JSON.stringify({ ...empty, header: 'x' }),
    JSON.stringify({ ...empty, hash: hash('a'), header: 'not-base64!' }),
    JSON.stringify({ ...empty, writable: 1 }),
  ])
    assert.throws(() => pluginResult(0, output, check), /响应无效/)
  assert.throws(() => pluginResult(127, '', check), /python3/)
  assert.throws(() => pluginResult(23, '', check), /权限/)
  assert.throws(
    () => pluginResult(0, JSON.stringify(empty), { action: 'install', source: 'new' }),
    /响应无效/,
  )
  const value = { ...empty, hash: hash('old') }
  assert.throws(() => pluginResult(0, JSON.stringify(value), { action: 'remove' }), /响应无效/)
})

test(
  'read-only check, install, conflict, replace and remove only the selected file',
  python,
  (t) => {
    const { config, plugins, file, run } = fixture(t)
    assert.deepEqual(run('check'), empty)
    assert.equal(fs.existsSync(config), false)
    const source = '// 旧版本\r\nexport default async function() { throw Error("unused") }'
    const expected = hash(source)
    const before = run('install', null, source)
    assert.deepEqual(before, { hash: expected, writable: true, header: '// 旧版本' })
    assert.deepEqual(run('check'), before)
    assert.equal(fs.readFileSync(file, 'utf8'), source)
    assert.equal(fs.statSync(file).mode & 0o077, 0)
    fs.writeFileSync(path.join(plugins, 'other.js'), 'untouched')
    assert.throws(() => run('install', null, 'conflict'), /重新检测/)
    assert.throws(() => run('install', hash('wrong'), 'conflict'), /重新检测/)
    assert.equal(fs.readFileSync(file, 'utf8'), source)
    const header = '😀'.repeat(8192)
    const next = run('install', expected, header + '\nnew')
    assert.equal(next.header, header)
    assert.deepEqual(run('check'), next)
    assert.throws(() => run('remove', expected), /重新检测/)
    assert.deepEqual(run('remove', next.hash), empty)
    assert.deepEqual(fs.readdirSync(plugins), ['other.js'])
    assert.throws(() => run('remove', next.hash), /重新检测/)
  },
)

test(
  'reject symlinks, multiply linked and non-regular files without touching their targets',
  python,
  (t) => {
    const { root, config, plugins, file, run } = fixture(t)
    const other = path.join(root, 'another')
    fs.mkdirSync(other)
    const target = path.join(other, 'file')
    fs.writeFileSync(target, 'private')
    for (const part of [config, plugins]) {
      fs.symlinkSync(other, part)
      assert.throws(() => run('check'), /链接/)
      assert.throws(() => run('install', null, 'bad'), /链接/)
      fs.unlinkSync(part)
      fs.mkdirSync(part)
    }
    for (const link of [fs.symlinkSync, fs.linkSync]) {
      link(target, file)
      assert.throws(() => run('check'), /链接/)
      assert.throws(() => run('install', hash('private'), 'bad'), /链接/)
      assert.throws(() => run('remove', hash('private')), /链接/)
      fs.unlinkSync(file)
    }
    fs.mkdirSync(file)
    assert.throws(() => run('check'), /非常规/)
    assert.deepEqual(fs.readdirSync(other), ['file'])
    assert.equal(fs.readFileSync(target, 'utf8'), 'private')
  },
)

test(
  'upgrade paths bypass module caches, keep the same path for rule edits and preserve unrelated names',
  python,
  (t) => {
    const { file, plugins, run } = fixture(t)
    const old = run('install', null, 'legacy')
    const a = '0123456789abcdef'
    const b = 'ffffffffffffffff'
    const pathFor = (id) => path.join(plugins, 'chamber-test@' + id + '.js')
    const others = [
      'chamber-test-more@' + a + '.js',
      'chamber-test@' + a + '0.js',
      'chamber-test@abc.js',
    ]
    for (const other of others) fs.writeFileSync(path.join(plugins, other), 'untouched')
    const v1 = run('install', old.hash, 'v1', a)
    assert.equal(fs.existsSync(file), false)
    assert.equal(fs.readFileSync(pathFor(a), 'utf8'), 'v1')
    assert.deepEqual(run('check'), v1)
    const updated = run('install', v1.hash, 'new settings', a)
    assert.throws(() => run('install', v1.hash, 'v2', b), /重新检测/)
    assert.equal(fs.existsSync(pathFor(b)), false)
    assert.equal(fs.readFileSync(pathFor(a), 'utf8'), 'new settings')
    const v2 = run('install', updated.hash, 'v2', b)
    assert.equal(fs.existsSync(pathFor(a)), false)
    assert.equal(fs.readFileSync(pathFor(b), 'utf8'), 'v2')
    assert.deepEqual(run('check'), v2)
    assert.deepEqual(run('remove', v2.hash), empty)
    assert.deepEqual(fs.readdirSync(plugins).sort(), others.sort())
  },
)

test('multiple versions for the same id block inspection, replacement and removal', python, (t) => {
  const { file, plugins, run } = fixture(t)
  const old = run('install', null, 'versioned', '0123456789abcdef')
  fs.writeFileSync(file, 'another plugin')
  assert.throws(() => run('check'), /多个同名/)
  assert.throws(() => run('install', old.hash, 'v2', 'ffffffffffffffff'), /多个同名/)
  assert.throws(() => run('remove', old.hash), /多个同名/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'another plugin')
  assert.deepEqual(fs.readdirSync(plugins).sort(), [
    'chamber-test.js',
    'chamber-test@0123456789abcdef.js',
  ])
})

test('failed removal of the previous revision rolls back the new file', python, (t) => {
  const { plugins, run } = fixture(
    t,
    `
import os, errno
unlink = os.unlink
def refuse_previous(path):
    if path == "chamber-test.js":
        raise PermissionError(errno.EACCES, "test")
    return unlink(path)
os.unlink = refuse_previous
`,
  )
  const old = run('install', null, 'keep me')
  assert.throws(() => run('install', old.hash, 'v2', '0123456789abcdef'), /权限/)
  assert.deepEqual(fs.readdirSync(plugins), ['chamber-test.js'])
  assert.deepEqual(run('check'), old)
})

test('overlong or malformed headers are unavailable, oversized files are rejected', python, (t) => {
  const { plugins, file, run } = fixture(t)
  fs.mkdirSync(plugins, { recursive: true })
  fs.writeFileSync(file, 'x'.repeat(32769))
  assert.equal(run('check').header, null)
  fs.writeFileSync(file, Buffer.from([0xff, 0x0a]))
  assert.equal(run('check').header, null)
  fs.truncateSync(file, 2 * 1024 * 1024 + 1)
  assert.throws(() => run('check'), /过大/)
})
