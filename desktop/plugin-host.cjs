'use strict'

const { validateHostRequest } = require('./plugin-manifest.cjs')

function confirmation(plugin, profile, directory) {
  const { files, commands, requests } = plugin.host
  const target = (profile.user ? profile.user + '@' : '') + profile.host
  return {
    type: 'warning',
    message: '允许「' + plugin.name + '」在 ' + target + ' 上运行以下操作？',
    detail: [
      plugin.id + ' · ' + plugin.version + (profile.sshPort ? ' · SSH ' + profile.sshPort : ''),
      '项目 ' + JSON.stringify(directory),
      '允许后插件可在后台重复操作。停用插件或断开连接可撤销授权。',
      commands.length && '命令以 SSH 账号运行，可修改文件、读取敏感信息和访问网络。',
      requests.length && '插件可从主机向以下地址发送数据。',
      ...files.map((file) => '读取 ' + JSON.stringify(file)),
      ...commands.map(({ program, args }) => '执行 ' + JSON.stringify([program, ...args])),
      ...requests.map(({ method, url }) => method + ' ' + new URL(url).href),
    ]
      .filter(Boolean)
      .join('\n'),
    buttons: ['取消', '允许'],
    defaultId: 0,
    cancelId: 0,
  }
}

// Grants belong to one live Worker. They never travel with the SSH connection
// or get stored in the plugin's settings. Pending prompts are revocable too.
function createPluginHost(confirm) {
  const grants = new Map()
  function stop(instanceID) {
    const grant = grants.get(instanceID)
    grants.delete(instanceID)
    grant?.controller.abort()
  }
  function invalidate() {
    for (const [id, grant] of grants) if (!grant.activeProfile()) stop(id)
  }
  function cancelAll() {
    for (const id of grants.keys()) stop(id)
  }

  async function handle(plugin, data, host, activeProfile) {
    const { instanceID, id, directory, route, digest } = data
    const profile = activeProfile()
    if (
      plugin.runtime !== 'worker' ||
      typeof instanceID !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(instanceID) ||
      !route ||
      !directory ||
      !profile
    )
      throw Error('主机、项目或插件已变化')
    const request = validateHostRequest(plugin, data.method, data.args)
    const scope = JSON.stringify([id, route, directory, digest])
    let grant = grants.get(instanceID)
    if (grant && grant.scope !== scope) throw Error('主机授权已失效')
    const authorized = !!grant?.approved
    if (request.op === 'current')
      return {
        value: {
          id,
          name: profile.alias || profile.host,
          host: profile.host,
          user: profile.user || '',
          sshPort: profile.sshPort ?? null,
          authorized,
        },
      }
    if (request.op === 'authorize') {
      if (authorized) return { value: true }
      if (grant) throw Error('正在等待主机授权')
      grant = { scope, activeProfile, controller: new AbortController() }
      grants.set(instanceID, grant)
      try {
        const { response } = await confirm(confirmation(plugin, profile, directory))
        if (grant.controller.signal.aborted || !activeProfile()) throw Error('主机授权已失效')
        grant.approved = response === 1
        return { value: grant.approved }
      } finally {
        if (!grant.approved && grants.get(instanceID) === grant) stop(instanceID)
      }
    }
    if (!authorized) throw Error('请先通过插件命令授权访问此主机')
    const { signal } = grant.controller
    const value = await host.hostRequest({ ...request, directory }, signal)
    if (signal.aborted || !activeProfile()) throw Error('主机授权已失效')
    return { value }
  }
  return { handle, stop, invalidate, cancelAll }
}

module.exports = { createPluginHost }
