'use strict'

// Package a previously built UI with verified Electron ZIPs. No download or
// publish fallback. ELECTRON_CACHE_DIR may point to a local artifact cache.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { build, Platform, Arch } = require('electron-builder')
const { version } = require('electron/package.json')
const checksums = require('electron/checksums.json')

const defaultCache = {
  darwin: path.join(os.homedir(), 'Library', 'Caches', 'electron'),
  win32: path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'electron',
    'Cache',
  ),
  linux: path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'electron'),
}
const cache = path.resolve(
  process.env.ELECTRON_CACHE_DIR ||
    process.env.electron_config_cache ||
    defaultCache[process.platform],
)
const variants = {
  mac: [Platform.MAC, Arch.arm64, 'darwin-arm64'],
  win: [Platform.WINDOWS, Arch.x64, 'win32-x64'],
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function packageTarget(name) {
  const [platform, arch, target] = variants[name]
  const zip = 'electron-v' + version + '-' + target + '.zip'
  const locations = [cache]
  if (fs.existsSync(cache)) {
    for (const entry of fs.readdirSync(cache, { withFileTypes: true })) {
      if (entry.isDirectory()) locations.push(path.join(cache, entry.name))
    }
  }
  const electronDist = locations
    .map((dir) => path.join(dir, zip))
    .find((file) => fs.existsSync(file))
  if (!electronDist) {
    const canInstall =
      !process.env.ELECTRON_CACHE_DIR && target === process.platform + '-' + process.arch
    const hint = canInstall ? 'Run "node node_modules/electron/install.js" or set' : 'Set'
    throw Error(
      `Missing ${zip} in ${cache}. ${hint} ELECTRON_CACHE_DIR to the folder containing the ZIP.`,
    )
  }
  if ((await digest(electronDist)) !== checksums[zip])
    throw Error('Electron SHA-256 mismatch: ' + zip)
  const artifacts = await build({
    targets: platform.createTarget('zip', arch),
    config: { electronDist },
    publish: 'never',
  })
  const output = artifacts.find((file) => file.endsWith('.zip'))
  if (!output) throw Error('Missing ZIP artifact for ' + target)
  const checksum = await digest(output)
  fs.writeFileSync(output + '.sha256', checksum + '  ' + path.basename(output) + '\n')
  console.log('Packaged', path.basename(output), checksum)
}

async function main() {
  const target = process.argv[2] || (process.platform === 'win32' ? 'win' : 'all')
  if (!['all', 'mac', 'win'].includes(target))
    throw Error('Usage: node scripts/package.cjs [all|mac|win]')
  if (process.platform === 'win32' && target !== 'win')
    throw Error('Windows can only package the Windows client. Run "npm.cmd run dist:win".')
  process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ||= '1'
  await Promise.all((target === 'all' ? Object.keys(variants) : [target]).map(packageTarget))
}
main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
