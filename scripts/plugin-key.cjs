'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { generateKeyPairSync } = require('node:crypto')
const home = path.join(require('node:os').homedir(), '.config', 'chamber-local-signing')
const keyFile = path.join(home, 'publisher.pem')
if (require.main === module) {
  const target = path.resolve(__dirname, '../desktop/plugin-key.cjs')
  if (fs.existsSync(target) || fs.existsSync(keyFile)) throw Error('已有发布密钥，未覆盖')
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    flag: 'wx',
    mode: 0o600,
  })
  fs.writeFileSync(
    target,
    'module.exports = ' + JSON.stringify(publicKey.export({ type: 'spki', format: 'pem' })) + '\n',
    { flag: 'wx' },
  )
  console.log('Created publisher key outside the repository:', keyFile)
}
module.exports = keyFile
