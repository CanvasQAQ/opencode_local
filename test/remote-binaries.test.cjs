'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { remoteBinaries } = require('../scripts/remote-binaries.cjs')

function config(t, settings = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-binaries-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'build.env'), settings)
  return dir
}

test('remote binary config uses only its two keys and keeps default PATH lookups when blank', (t) => {
  const dir = config(t, '# empty\nREMOTE_OPENCODE_BIN=\nREMOTE_CURSOR_AGENT_BIN=\n')
  assert.deepEqual(remoteBinaries(dir, { SOME_TOKEN: 'private' }), {
    opencode: [],
    'cursor-agent': [],
  })
  fs.writeFileSync(path.join(dir, 'build.local.env'), 'REMOTE_OPENOCDE_BIN=/opt/opencode')
  assert.throws(() => remoteBinaries(dir, {}), /未知字段/)
})

test('executable paths stay literal, with local and CI overrides and a stable search order', (t) => {
  const dir = config(
    t,
    'REMOTE_OPENCODE_BIN=/srv/v1/:/srv/v2/opencode:/srv/v1/opencode\nREMOTE_CURSOR_AGENT_BIN=/opt/bin/\n',
  )
  fs.writeFileSync(
    path.join(dir, 'build.local.env'),
    'REMOTE_CURSOR_AGENT_BIN="/opt/工具 #1/cursor-agent"',
  )
  assert.deepEqual(remoteBinaries(dir, {}), {
    opencode: ['/srv/v1/opencode', '/srv/v2/opencode'],
    'cursor-agent': ['/opt/工具 #1/cursor-agent'],
  })
  assert.deepEqual(
    remoteBinaries(dir, { REMOTE_OPENCODE_BIN: "/a b/c'd", REMOTE_CURSOR_AGENT_BIN: '' }),
    {
      opencode: ["/a b/c'd"],
      'cursor-agent': [],
    },
  )
})

test('invalid remote paths are rejected at build time', (t) => {
  const dir = config(t)
  for (const value of [
    'relative',
    '~/bin',
    '/a/../b',
    '/a::/b',
    '/one\n/two',
    'D:\\tmp\\tool',
    '/a:\0',
  ])
    assert.throws(
      () => remoteBinaries(dir, { REMOTE_CURSOR_AGENT_BIN: value }),
      /REMOTE_CURSOR_AGENT_BIN/,
    )
})
