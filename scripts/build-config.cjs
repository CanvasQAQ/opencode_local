'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { parseEnv } = require('node:util')

const programs = {
  REMOTE_OPENCODE_BIN: 'opencode',
  REMOTE_CURSOR_AGENT_BIN: 'cursor-agent',
}

function buildConfig(root, env = process.env) {
  const settings = {}
  for (const name of ['build.env', 'build.local.env']) {
    const file = path.join(root, name)
    if (name === 'build.local.env' && !fs.existsSync(file)) continue
    const values = parseEnv(fs.readFileSync(file, 'utf8'))
    for (const key of Object.keys(values))
      if (key !== 'BUNDLED_PLUGINS' && !Object.hasOwn(programs, key))
        throw Error(name + ' 中有未知字段 ' + key)
    Object.assign(settings, values)
  }
  const read = (key) => (env[key] ?? settings[key] ?? '').trim()
  const plugins = read('BUNDLED_PLUGINS')
  const targets = plugins ? plugins.split(',').map((target) => target.trim()) : []
  if (targets.includes('')) throw Error('BUNDLED_PLUGINS 中的插件名或目录不能为空')

  // The build machine may be Windows. Only the remote binaries use Linux paths.
  const binaries = {}
  for (const [key, program] of Object.entries(programs)) {
    const value = read(key)
    const files = value
      ? value.split(':').map((part) => {
          const name = part.trim()
          if (
            !path.posix.isAbsolute(name) ||
            /[\x00-\x1f\x7f]/.test(name) ||
            name.split('/').some((p) => p === '.' || p === '..')
          )
            throw Error(key + ' 需要远端 Linux 绝对路径，多个路径用冒号分隔')
          return name.endsWith('/') ? name + program : name
        })
      : []
    binaries[program] = [...new Set(files)]
  }
  return { binaries, targets }
}

module.exports = { buildConfig }
