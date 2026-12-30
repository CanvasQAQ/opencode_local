'use strict'
const { spawn } = require('node:child_process')
const path = require('node:path')

async function run(name) {
  const [file, ...args] = name === 'restore' ? ['restore-ui.cjs'] : ['ui.cjs', name]
  const start = performance.now()
  const child = spawn(process.execPath, [path.join(__dirname, file), ...args], {
    stdio: 'inherit',
    windowsHide: true,
  })
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', resolve)
  })
  if (code !== 0) throw Error('UI test failed: ' + name)
  console.log('✓ %s (%ss)', name, ((performance.now() - start) / 1000).toFixed(1))
}

async function main() {
  const names = process.argv.slice(2)
  if (names.length > 1) throw Error('Choose one UI test, or navigation for settings and sidebar')
  if (names.length) return run(names[0])
  const start = performance.now()
  // Each process owns its temporary profile. Limit concurrent launches to two.
  const workspace = [
    'workbench',
    'navigation',
    'restore',
    'agents',
    'cursor',
    'plugin-status',
    'plugin-host',
  ]
  async function sequence(names) {
    for (const name of names) await run(name)
  }
  if (process.env.CHAMBER_TEST_SHOW === '1') {
    await sequence(['main', ...workspace])
  } else await Promise.all([run('core'), sequence([...workspace, 'tools'])])
  console.log('✓ Desktop UI (%ss)', ((performance.now() - start) / 1000).toFixed(1))
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
