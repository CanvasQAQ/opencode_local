'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { cursor } = require('../desktop/engines.cjs')
const { createCliSessions } = require('../renderer/cli-sessions.mjs')
const { draftOf } = require('../renderer/outbox.mjs')

const native = {
  models: [
    { key: 'sonnet', name: 'Sonnet', current: true },
    { key: 'auto', name: 'Auto' },
  ],
}

function setup(...catalogs) {
  const drafts = {}
  const desktop = { agent: async () => catalogs.shift() }
  const project = {
    host: { desk: { desktop }, drafts },
    directory: '/work',
    online: true,
    api: { route: 'first' },
    changed() {},
  }
  const cli = createCliSessions(project)
  const draft = (id = cursor.draft) => draftOf(drafts, project.directory + '\0' + id)
  return { cli, project, draft }
}

test('Cursor seeds fresh drafts from the native auto ID, including a cached catalog', async () => {
  const { cli, draft } = setup(native)
  for (const model of ['', 'custom[effort=high]']) {
    const id = cursor.prefix + crypto.randomUUID()
    cli.restore({ sessionID: id, model, mode: 'plan' })
    await cli.loadModels(id)
    assert.equal(draft(id).model, model)
  }
  const fresh = draft()
  await cli.loadModels(cursor.draft)
  assert.equal(fresh.model, 'auto')
})

test('Cursor preserves explicit CLI default and manual IDs across discovery and refresh', async () => {
  for (const model of ['', 'manual[effort=high]']) {
    const { cli, draft } = setup(native, native)
    const fresh = draft()
    const pending = cli.loadModels(cursor.draft)
    Object.assign(fresh, { model, modelChosen: true })
    await pending
    assert.equal(fresh.model, model)
    await cli.loadModels(cursor.draft, true)
    assert.equal(fresh.model, model)
  }
})

test('Cursor falls back when auto is absent, discovery fails or --model is unsupported', async () => {
  for (const result of [{ models: [{ key: 'other', name: 'Auto' }] }, null, { model: false }]) {
    const { cli, draft } = setup(native, result)
    const fresh = draft()
    await cli.loadModels(cursor.draft)
    assert.equal(fresh.model, 'auto')
    await cli.loadModels(cursor.draft, true)
    assert.equal(fresh.model, '')
  }
})

test('A delayed Cursor catalog from another connection cannot set the new default', async () => {
  const pending = Promise.withResolvers()
  const { cli, project, draft } = setup(pending.promise, { models: [{ key: 'other' }] })
  const fresh = draft()
  const old = cli.loadModels(cursor.draft)
  project.api.route = 'second'
  await cli.loadModels(cursor.draft)
  pending.resolve(native)
  await old
  assert.equal(fresh.model, '')
})
