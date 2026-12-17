import lock from './permission-lock.cjs'

export async function replyPermission(
  { d, directory, api, attempts, reconcile, update },
  item,
  mode,
) {
  const key = lock.keyOf(directory, item)
  if (!['once', 'reject'].includes(mode)) throw Error('审批回复无效')
  if (!d.live || !d.permission[item.sessionID]?.includes(item) || !lock.claimManual(attempts, key))
    throw Error('审批请求已处理')
  update()
  try {
    const result = await api('/permission/' + encodeURIComponent(item.id) + '/reply', {
      method: 'POST',
      body: { reply: mode },
    })
    if (result === false) throw Error('服务端未接受回复')
    attempts.set(key, { done: true })
  } catch (e) {
    attempts.set(key, { failed: true })
    throw e
  } finally {
    update()
  }
  await reconcile()
  return true
}
