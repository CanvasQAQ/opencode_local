'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { parseEnv } = require('node:util')

const keys = {
  REMOTE_OPENCODE_BIN: 'opencode',
  REMOTE_CURSOR_AGENT_BIN: 'cursor-agent',
}

// The build machine may be Windows. Interpret paths only as Linux paths and
// defer checking existence and execute permission to the actual SSH host.
function remoteBinaries(root, env = process.env) {
  const settings = {}
  for (const name of ['build.env', 'build.local.env']) {
    const file = path.join(root, name)
    if (name === 'build.local.env' && !fs.existsSync(file)) continue
    const values = parseEnv(fs.readFileSync(file, 'utf8'))
    for (const key of Object.keys(values))
      if (!Object.hasOwn(keys, key)) throw Error(name + ' 中有未知字段 ' + key)
    Object.assign(settings, values)
  }
  const result = {}
  for (const [key, program] of Object.entries(keys)) {
    const value = (env[key] ?? settings[key] ?? '').trim()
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
    result[program] = [...new Set(files)]
  }
  return result
}

module.exports = { remoteBinaries }
