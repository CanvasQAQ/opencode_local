'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { verifyPackage } = require('../desktop/plugins.cjs')
const { readWorker, archive, write } = require('../plugin-sdk/pack.cjs')

const root = path.join(__dirname, '..')
const approvalPackages = new Map([
  [path.join(root, 'modules/auto-approval'), 'quick-approval'],
  [path.join(root, 'modules/personal-approval'), 'personal-approval'],
])

// The approval plugin bundles its React entry point and styles separately.
function buildApproval(folder) {
  const { buildSync } = require('esbuild')
  const manifest = require(path.join(folder, 'manifest.json'))
  const result = buildSync({
    absWorkingDir: root,
    entryPoints: [path.join(folder, 'index.jsx')],
    outfile: 'plugin.js',
    write: false,
    bundle: true,
    minify: true,
    target: 'chrome130',
    format: 'iife',
    globalName: 'extension',
    banner: {
      js: 'export default function({ React, Button, Select, X, ChevronRight, Plus, ShieldCheck, Shield, ChevronDown, createPortal }) { const { useLayoutEffect, useRef, useState } = React;',
    },
    footer: { js: 'return extension;}' },
    metafile: true,
  })
  for (const input of Object.keys(result.metafile.inputs)) {
    if (
      !input.startsWith('modules/auto-approval/') &&
      !path.resolve(root, input).startsWith(folder + path.sep) &&
      input !== 'renderer/permission-lock.cjs'
    )
      throw Error('Unexpected plugin dependency: ' + input)
  }
  const output = (ext) => result.outputFiles.find((file) => file.path.endsWith(ext)).text
  return { ...manifest, script: output('.js'), css: output('.css') }
}

function buildPlugin(target) {
  const candidates = [
    path.resolve(target),
    path.resolve(root, 'modules', target),
    path.resolve(root, 'plugin-sdk/examples', target),
    path.resolve(root, 'plugin-sdk', target),
  ]
  const folder = candidates.find((dir) => fs.existsSync(path.join(dir, 'manifest.json')))
  if (!folder) throw Error('找不到插件清单 ' + target)
  const approval = approvalPackages.get(folder)
  const plugin = approval ? buildApproval(folder) : readWorker(folder)
  const bytes = archive(plugin)
  const { info } = verifyPackage(bytes)
  return { bytes, info, filename: approval || info.id }
}

function bundledPlugins(targets) {
  const ids = new Set()
  return targets.map((target) => {
    const { bytes, info } = buildPlugin(target)
    if (ids.has(info.id)) throw Error('BUNDLED_PLUGINS 中的插件标识重复 ' + info.id)
    ids.add(info.id)
    return bytes.toString('utf8')
  })
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2)
    if (args.length > 1 || args[0]?.startsWith('-'))
      throw Error('用法 npm run plugin:build -- [插件名或目录]')
    const { bytes, info, filename } = buildPlugin(args[0] || 'auto-approval')
    console.log('已打包', write(bytes, filename, info.version, 'dist/plugins'))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { bundledPlugins }
