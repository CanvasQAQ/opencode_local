'use strict'
// This tool ships with the SDK. Keep it independent of the desktop app and npm.
const fs = require('node:fs')
const path = require('node:path')
const { Script } = require('node:vm')
const { sign } = require('node:crypto')

const limit = 2 * 1024 * 1024

function readWorker(folder) {
  const read = (name) => {
    const file = path.join(folder, name)
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > limit) throw Error('插件文件无效或过大 ' + file)
    return fs.readFileSync(file, 'utf8')
  }
  const manifest = JSON.parse(read('manifest.json'))
  if (
    manifest?.api !== 2 ||
    (manifest.runtime !== undefined && manifest.runtime !== 'worker') ||
    manifest.id === 'permission-review' ||
    typeof manifest.name !== 'string' ||
    !manifest.name.trim() ||
    !Array.isArray(manifest.permissions) ||
    'script' in manifest ||
    'serverScript' in manifest ||
    'css' in manifest
  )
    throw Error('请使用 API 2 的 Worker 插件清单，入口为独立的 index.js')
  if (fs.existsSync(path.join(__dirname, 'plugin-manifest.cjs')))
    require('./plugin-manifest.cjs').validateManifest(manifest)
  const script = read('index.js')
  // Compile for diagnostics. Never evaluate an input script when packing.
  new Script('"use strict";\n' + script, { filename: 'index.js', lineOffset: -1 })
  if (!script.trim()) throw Error('index.js 不能为空')
  if (manifest.server === undefined) return { ...manifest, script }
  if (manifest.server?.entry !== 'server.js') throw Error('服务端入口必须为 server.js')
  const serverScript = read('server.js')
  new Script('"use strict";\n' + serverScript, { filename: 'server.js', lineOffset: -1 })
  if (!serverScript.trim()) throw Error('server.js 不能为空')
  return { ...manifest, script, serverScript }
}

function archive(plugin, signingKey) {
  const payload = JSON.stringify(plugin)
  const envelope = { payload }
  if (signingKey)
    envelope.signature = sign(null, Buffer.from(payload), signingKey).toString('base64')
  const bytes = Buffer.from(JSON.stringify(envelope))
  if (bytes.byteLength > limit) throw Error('插件包不能超过 2 MB')
  return bytes
}

function write(bytes, id, version, directory) {
  if (
    typeof id !== 'string' ||
    !/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(id) ||
    typeof version !== 'string' ||
    !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version)
  )
    throw Error('请检查 manifest.json 的 id 和 version')
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, id + '-' + version + '.chamber-plugin')
  fs.writeFileSync(file, bytes)
  return file
}

if (require.main === module) {
  try {
    const [folder, out = 'dist'] = process.argv.slice(2)
    if (!folder || process.argv.length > 4) throw Error('用法 node pack.cjs <插件目录> [输出目录]')
    const plugin = readWorker(folder)
    console.log('已打包（未签名）', write(archive(plugin), plugin.id, plugin.version, out))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { readWorker, archive, write }
