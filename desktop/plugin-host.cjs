'use strict'

const { randomUUID } = require('node:crypto')
const { validateHostRequest } = require('./plugin-manifest.cjs')
const { sameLogin } = require('./store.cjs')

function access(plugin, profile) {
  const { files, commands, requests } = plugin.host
  if (!files.length && !commands.length && !requests.length) return { authorization: 'none' }
  if (plugin.trustedHost) return { authorization: 'bundled', key: 'bundled' }
  const grant = plugin.hostGrants?.find((item) => sameLogin(item, profile))
  if (!grant) return { authorization: 'none' }
  return { key: grant.key, authorization: 'host' }
}

// A Worker owns its requests, never the saved authorization. Only the registry
// can supply approved grants and identify packages shipped in this build.
function createPluginHost(plugins, send) {
  const workers = new Map()
  let pending

  function answer(token, approved) {
    if (!pending || pending.token !== token) return
    pending.resolve(approved === true)
    pending = null
    send({ type: 'close', token })
  }
  function stop(instanceID) {
    const worker = workers.get(instanceID)
    workers.delete(instanceID)
    worker?.controller.abort()
    if (worker && pending?.worker === worker) answer(pending.token, false)
  }
  function invalidate() {
    if (!workers.size) return
    const list = plugins.status()
    for (const [id, worker] of workers) {
      const profile = worker.activeProfile()
      const plugin = list.find((item) => item.enabled && item.digest === worker.digest)
      if (!profile || !plugin || (worker.key && access(plugin, profile).key !== worker.key))
        stop(id)
    }
  }
  function cancelAll() {
    for (const id of workers.keys()) stop(id)
  }

  async function authorize(worker, plugin, profile) {
    if (pending) throw Error('正在等待主机授权')
    const { id, name, version, host } = plugin
    const token = randomUUID()
    const approved = await new Promise((resolve) => {
      pending = { worker, token, resolve }
      send({
        type: 'prompt',
        prompt: {
          token,
          plugin: { id, name, version, host },
          host: profile.host,
          user: profile.user || '',
          sshPort: profile.sshPort ?? null,
        },
      })
    })
    const current = worker.activeProfile()
    if (worker.controller.signal.aborted || !current || !sameLogin(current, profile))
      throw Error('主机授权已失效')
    if (!approved) return false
    const grant = plugins.grantHost(worker.digest, profile)
    worker.key = grant.key
    invalidate()
    send({ type: 'grants', plugins: plugins.status() })
    return true
  }

  async function handle(plugin, data, host, activeProfile) {
    const { instanceID, id, directory, route, digest } = data
    const profile = activeProfile()
    if (
      plugin.runtime !== 'worker' ||
      !plugin.enabled ||
      plugin.digest !== digest ||
      typeof instanceID !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(instanceID) ||
      !route ||
      !directory ||
      !profile ||
      profile.id !== id
    )
      throw Error('主机、项目或插件已变化')
    const request = validateHostRequest(plugin, data.method, data.args)
    // Keep live requests bound to their original working directory even
    // though the saved permission follows the SSH login across projects.
    const scope = JSON.stringify([id, route, directory, digest])
    let worker = workers.get(instanceID)
    if (worker && worker.scope !== scope) throw Error('主机授权已失效')
    const { authorization, key } = access(plugin, profile)
    const authorized = authorization !== 'none'
    if (request.op === 'current')
      return {
        value: {
          id,
          name: profile.alias || profile.host,
          host: profile.host,
          user: profile.user || '',
          sshPort: profile.sshPort ?? null,
          authorized,
          authorization,
        },
      }
    if (request.op !== 'authorize' && !authorized) throw Error('请先通过插件命令授权访问此主机')
    if (!worker) {
      worker = { scope, digest, activeProfile, controller: new AbortController() }
      workers.set(instanceID, worker)
    }
    if (request.op === 'authorize') {
      return { value: authorized || (await authorize(worker, plugin, profile)) }
    }
    worker.key = key
    const { signal } = worker.controller
    const value = await host.hostRequest({ ...request, directory }, signal)
    if (signal.aborted || !activeProfile()) throw Error('主机授权已失效')
    return { value }
  }
  return { handle, answer, stop, invalidate, cancelAll }
}

module.exports = { createPluginHost }
