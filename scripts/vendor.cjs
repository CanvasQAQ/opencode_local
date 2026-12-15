// Export only the source files reached by the local desktop build.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const hash = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
const commit = '614d7f76e581a132a86575c03d3fa9aad5e624b6'
const files = Object.keys(require('../vendor/manifest.json').hashes)
  .filter((p) => p.endsWith('.ts'))
  .map((p) => p.replace('vendor/openchamber/', 'upstream/'))
if (!files.length || fs.readFileSync('upstream/.git/HEAD', 'utf8').trim() !== commit)
  throw Error('Expected pinned upstream tree and initial source manifest')
const hashes = {}
for (const src of [...files, 'upstream/LICENSE']) {
  const dest = src.replace('upstream/', 'vendor/openchamber/')
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(src, dest)
  hashes[dest] = hash(src)
}
fs.writeFileSync(
  'vendor/manifest.json',
  JSON.stringify(
    { repository: 'https://github.com/openchamber/openchamber', version: '1.24.2', commit, hashes },
    null,
    2,
  ) + '\n',
)
