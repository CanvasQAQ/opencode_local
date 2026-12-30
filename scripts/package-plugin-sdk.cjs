'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

// Only ship the documented examples and tools. Developer copies, local
// packages and credentials must stay out of the archive.
const files = [
  'plugin-sdk/README.md',
  'plugin-sdk/api.d.ts',
  'plugin-sdk/pack.cjs',
  'plugin-sdk/template/manifest.json',
  'plugin-sdk/template/index.js',
  'plugin-sdk/examples/session-summary/manifest.json',
  'plugin-sdk/examples/session-summary/index.js',
  'plugin-sdk/examples/status-demo/manifest.json',
  'plugin-sdk/examples/status-demo/index.js',
  'plugin-sdk/examples/host-status/manifest.json',
  'plugin-sdk/examples/host-status/index.js',
  'modules/context-images/manifest.json',
  'modules/context-images/index.js',
  'modules/context-images/server.js',
  'desktop/plugin-manifest.cjs',
]
const root = path.join(__dirname, '..')
const output = path.join(root, 'dist/plugins/plugin-sdk.zip')
const zip = `
from io import BytesIO
from pathlib import Path
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

buffer = BytesIO()
with ZipFile(buffer, 'w') as archive:
    for file in sys.argv[1:]:
        source = Path(file)
        if source.is_symlink() or not source.is_file():
            raise ValueError(file)
        entry = ZipInfo(file.replace('desktop/', 'plugin-sdk/').replace('modules/', 'plugin-sdk/examples/'))
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, source.read_bytes(), compress_type=ZIP_DEFLATED)
sys.stdout.buffer.write(buffer.getvalue())
`
const python = process.platform === 'win32' ? 'python' : 'python3'
const bytes = execFileSync(python, ['-c', zip, ...files], { cwd: root })
fs.mkdirSync(path.dirname(output), { recursive: true })
fs.writeFileSync(output, bytes)
console.log('已打包', output)
