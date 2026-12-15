// Optional integration test with a disposable loopback SSH listener and two throwaway keys.
// No command execution, existing SSH configuration or external network access.
const { Server, utils } = require('ssh2')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const net = require('node:net')
const { spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const { startFixture } = require('../fixture.cjs')
const { SshConnection } = require('../../desktop/ssh.cjs')
async function test() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-test-'))
  const hostKey = utils.generateKeyPairSync('ed25519')
  const client = utils.generateKeyPairSync('ed25519')
  const key = utils.parseKey(client.public)
  const fixture = await startFixture()
  const remote = Number(new URL(fixture.origin).port)
  const server = new Server({ hostKeys: [hostKey.private] }, (conn) => {
    conn.on('authentication', (auth) => {
      if (
        auth.method === 'publickey' &&
        auth.key.data.equals(key.getPublicSSH()) &&
        (!auth.signature || key.verify(auth.blob, auth.signature) === true)
      )
        auth.accept()
      else auth.reject()
    })
    conn.on('tcpip', (accept, reject, info) => {
      if (info.destIP !== '127.0.0.1' || info.destPort !== remote) return reject()
      const stream = accept()
      const sock = net.connect(remote, '127.0.0.1')
      stream.on('error', () => sock.destroy())
      sock.on('error', () => stream.destroy())
      sock.pipe(stream).pipe(sock)
    })
    conn.on('session', (_, reject) => reject())
    conn.on('error', () => conn.end())
  })
  const config = path.join(dir, 'config')
  const ssh = new SshConnection({
    spawn: (file, args, options) => spawn(file, ['-F', config, ...args], options),
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = server.address().port
    fs.writeFileSync(path.join(dir, 'known_hosts'), '[127.0.0.1]:' + port + ' ' + hostKey.public + '\n')
    fs.writeFileSync(path.join(dir, 'identity'), client.private, { mode: 0o600 })
    fs.writeFileSync(
      config,
      `Host local-test
      HostName 127.0.0.1
      User test
      Port ${port}
      IdentityFile "${path.join(dir, 'identity')}"
      IdentityAgent none
      IdentitiesOnly yes
      UserKnownHostsFile "${path.join(dir, 'known_hosts')}"
      GlobalKnownHostsFile none
`,
    )
    const { origin, version } = await ssh.connect({ host: 'local-test', port: remote })
    assert.equal(version, '1.19.6')
    const response = await fetch(origin + '/session?directory=/work/demo')
    assert.equal((await response.json())[0].id, 'ses_demo')
    console.log('✓ System OpenSSH -> authenticated loopback tunnel -> fixture session')
  } finally {
    await ssh.disconnect()
    server.close()
    fixture.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
test().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
