'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { verifyPackage } = require('../desktop/plugins.cjs')
const { readWorker, archive, write } = require('../plugin-sdk/pack.cjs')

const root = path.join(__dirname, '..')
const nativeDir = path.join(root, 'modules/auto-approval')

// Only the bundled first-party approval extension uses the signed React bridge.
function buildApproval() {
  const { buildSync } = require('esbuild')
  const manifest = require('../modules/auto-approval/manifest.json')
  const result = buildSync({
    absWorkingDir: root,
    entryPoints: ['modules/auto-approval/index.jsx'],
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
    if (!input.startsWith('modules/auto-approval/') && input !== 'renderer/permission-lock.cjs')
      throw Error('Unexpected plugin dependency: ' + input)
  }
  const output = (ext) => result.outputFiles.find((file) => file.path.endsWith(ext)).text
  return { ...manifest, script: output('.js'), css: output('.css') }
}

function build(args) {
  const targets = args.filter((arg) => arg !== '--sign')
  if (targets.length > 1 || targets.some((arg) => arg.startsWith('-')))
    throw Error('用法 npm run plugin:build -- [插件名或目录] [--sign]')
  const target = targets[0] || 'auto-approval'
  const candidates = [
    path.resolve(target),
    path.resolve(root, 'modules', target),
    path.resolve(root, 'plugin-sdk/examples', target),
    path.resolve(root, 'plugin-sdk', target),
  ]
  const folder = candidates.find((dir) => fs.existsSync(path.join(dir, 'manifest.json')))
  if (!folder) throw Error('找不到插件清单 ' + target)
  const approval = folder === nativeDir
  const plugin = approval ? buildApproval() : readWorker(folder)
  const signed = approval || args.includes('--sign')
  const key = signed ? fs.readFileSync(require('./plugin-key.cjs')) : null
  const bytes = archive(plugin, key)
  verifyPackage(bytes)
  const file = write(bytes, approval ? 'quick-approval' : plugin.id, plugin.version, 'dist/plugins')
  console.log(signed ? '已签名并验证' : '已打包（未签名）', file)
}

try {
  build(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
