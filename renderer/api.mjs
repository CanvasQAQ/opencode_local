export const clean = (path) => path?.replace(/\/+$/, '') || '/'
export const leaf = (path) => path?.split('/').pop() || path
function urlFor(path, directory, route) {
  if (!route) throw Error('连接已断开')
  const target = new URL('/api' + path, location.origin)
  if (directory && !target.searchParams.has('directory'))
    target.searchParams.set('directory', directory)
  target.searchParams.set('__oc', route)
  return target.pathname + target.search
}
export function remote(directory, route) {
  const api = async (path, options = {}) => {
    const { onCursor, ...init } = options
    const url = api.url(path)
    let res, text
    try {
      res = await fetch(url, {
        ...init,
        redirect: 'error',
        headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      })
      text = await res.text()
    } catch (error) {
      if (error?.name === 'TimeoutError' || init.signal?.reason?.name === 'TimeoutError')
        throw Error('等待 OpenCode 响应超时，请核对服务状态后重试')
      if (init.signal?.aborted) throw Error('请求已取消')
      if (res) throw Error('响应读取中断，请核对服务端状态后重试')
      throw Error('连接中断，请核对会话状态后重试')
    }
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }
    if (!res.ok) {
      const detail =
        data?.data?.message ||
        data?.error?.data?.message ||
        data?.error?.message ||
        data?.message ||
        data?.error ||
        data
      const message = typeof detail === 'string' ? detail : detail && JSON.stringify(detail)
      const error = Error(
        'HTTP ' + res.status + ' · ' + (message && message !== '{}' ? message : '请求失败'),
      )
      error.status = res.status
      throw error
    }
    onCursor?.(res.headers.get('x-next-cursor'))
    return data
  }
  api.url = (path) => urlFor(path, directory, route)
  api.route = route
  return api
}
export const post = (api, path, body = {}) => api(path, { method: 'POST', body })
export function defaultsFor(d, sessionID, agentName) {
  const agents = d.agent
  const last = d.message[sessionID]?.findLast((m) => m.role === 'user')
  const session = d.session.find((s) => s.id === sessionID)
  const knownAgent = (name) => agents.find((a) => a.name === name)
  const agent =
    knownAgent(agentName) ||
    knownAgent(last?.agent) ||
    knownAgent(session?.agent) ||
    knownAgent(d.defaults?.default_agent) ||
    knownAgent('build') ||
    (agents.length === 1 ? agents[0] : undefined)
  const keyOf = (model) => model && model.providerID + '/' + (model.modelID || model.id)
  const knownModel = (key) => d.models.find((m) => m.key === key)
  const providerDefaults = [
    ...new Set(Object.entries(d.providerDefaults || {}).map(([p, m]) => p + '/' + m)),
  ]
  const model =
    knownModel(keyOf(last?.model)) ||
    knownModel(keyOf(session?.model)) ||
    knownModel(keyOf(agent?.model)) ||
    knownModel(d.defaults?.model) ||
    (providerDefaults.length === 1 ? knownModel(providerDefaults[0]) : undefined) ||
    (d.models.length === 1 ? d.models[0] : undefined)
  return { agent: agent?.name || '', model: model?.key || '' }
}
