'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { projectLabels, orderedProjects, projectKey } = require('../renderer/projects.mjs')

function computer(host, props = {}) {
  const profile = { host, port: 4096, ...props }
  const machine = { id: host + profile.port, profile, projects: new Map() }
  machine.add = (directory) => {
    const p = { host: machine, directory }
    machine.projects.set(directory, p)
    return p
  }
  return machine
}

test('only duplicate folder names get a qualifier, independent of visibility and connection state', () => {
  const a = computer('alpha', { alias: '开发', user: 'alice', sshPort: 2222 })
  const b = computer('beta')
  const first = a.add('/repo/demo')
  const second = b.add('/repo/demo')
  const third = b.add('/work/unique')
  const desk = {
    hosts: new Map([
      [a.id, a],
      [b.id, b],
    ]),
    order: [third, first, second].map(projectKey),
  }
  assert.deepEqual(orderedProjects(desk), [third, first, second])
  const labels = projectLabels(orderedProjects(desk))
  assert.deepEqual(
    labels.map((r) => r.detail),
    ['', '开发', 'beta'],
  )
  assert.equal(labels[1].address, '开发 · alice@alpha:2222 · OpenCode 4096')
  assert.equal(labels[2].name, 'demo')
  assert.equal(projectLabels([first])[0].detail, '')
})

test('same name on one host uses the shortest distinct parent, duplicate aliases and service ports remain distinguishable', () => {
  const a = computer('dev', { alias: '工作站' })
  const b = computer('dev', { alias: '工作站', port: 4011 })
  const c = computer('other', { alias: '工作站' })
  const rows = projectLabels([
    a.add('/team/ui/a'),
    a.add('/lib/ui/a'),
    a.add('/test/a'),
    b.add('/team/ui/a'),
    c.add('/a'),
  ])
  assert.deepEqual(
    rows.map((r) => r.detail),
    ['dev · 4096 · team/ui', 'dev · 4096 · lib/ui', 'dev · 4096 · test', 'dev · 4011', 'other'],
  )
})
