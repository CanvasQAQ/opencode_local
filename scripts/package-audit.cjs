'use strict'

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const asar = require('@electron/asar')

// Inspect the actual archive before signing. In particular, reject accidental
// inclusion of source trees, credentials, tests, source maps and host settings.
module.exports = async function auditPackage({ appOutDir, packager }) {
  const resources = packager.getResourcesDir(appOutDir)
  // Custom cached Electron distributions retain this unneeded sample app.
  fs.rmSync(path.join(resources, 'default_app.asar'), { force: true })
  const archive = path.join(resources, 'app.asar')
  const root = packager.projectDir
  const expected = [
    'package.json',
    'build/app.js',
    'build/app.css',
    'build/remote-binaries.json',
    'build/bundled-plugins.json',
    'build/index.html',
    'build/OpenChamber-LICENSE.txt',
    ...['build/app.js.LEGAL.txt', 'build/app.css.LEGAL.txt'].filter((file) =>
      fs.existsSync(path.join(root, file)),
    ),
    ...fs
      .readdirSync(path.join(root, 'desktop'))
      .filter((file) => file.endsWith('.cjs'))
      .map((file) => 'desktop/' + file),
  ].sort()
  const actual = asar
    .listPackage(archive)
    .map((file) => file.replace(/^[/\\]/, ''))
    .filter((file) => !asar.statFile(archive, file).files)
    .map((file) => file.split(path.sep).join('/'))
    .sort()
  assert.deepEqual(actual, expected, 'Unexpected or missing packaged files')
  const metadata = JSON.parse(asar.extractFile(archive, 'package.json').toString())
  assert.equal(metadata.main, 'desktop/main.cjs')
  assert.ok(!metadata.devDependencies, 'Development dependencies must not ship')
  for (const file of expected) {
    if (file === 'package.json') continue
    const bundled = asar.extractFile(archive, file)
    if (file === 'build/app.js' || file === 'build/app.css')
      assert.ok(
        !bundled.includes('approvalSettings') && !bundled.includes('reviewCommands'),
        'Bundled plugin implementation',
      )
    assert.ok(
      bundled.equals(fs.readFileSync(path.join(root, file))),
      'Stale or modified file: ' + file,
    )
  }
  console.log('ASAR verified:', expected.length, 'runtime files')
}
