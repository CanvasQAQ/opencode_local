const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' })
function characterCount(text) {
  let count = 0
  for (const _ of segments.segment(text)) count++
  return count
}

/** @param {import('../../api').PluginAPI} api */
function activate(api) {
  const lastIdle = new Map()
  api.events.on('session.idle', (session) => {
    if (session) lastIdle.set(session.id, new Date().toLocaleTimeString('zh-CN'))
  })

  api.commands.register('show', async ({ session }) => {
    const target = session || (await api.sessions.current())
    if (!target) return
    const messages = await api.messages.list(target.id)
    const includeAssistant = await api.settings.get('includeAssistant')
    const lines = [target.title, '已加载 ' + messages.length + ' 条消息', '']
    function count(role, label) {
      const rows = messages.filter((message) => message.role === role)
      const total = rows.reduce((sum, row) => sum + characterCount(row.text), 0)
      lines.push(label + ' · ' + rows.length + ' 条消息，' + total + ' 个字符')
    }
    count('user', '用户')
    if (includeAssistant) count('assistant', '助手')
    if (lastIdle.has(target.id)) lines.push('', '最近完成于 ' + lastIdle.get(target.id))
    await api.ui.show({ title: '会话速览', text: lines.join('\n'), view: 'panel' })
  })

  api.commands.register('count-message', async ({ message }) => {
    if (!message) return
    await api.ui.show({
      title: '消息字数',
      text: characterCount(message.text) + ' 个字符（含空格和换行）',
      view: 'dialog',
    })
  })
}
