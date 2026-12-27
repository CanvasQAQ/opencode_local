'use strict'

const validID = (id) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(id)

// One process per prompt. Only accept IDs reported by this project's CLI,
// never the most recent chat in a directory shared by several conversations.
function cursorTurn({ text, resume, bind, emit }) {
  // --force includes workspace trust and auto-approves tools in print mode.
  const argv = ['cursor-agent', '-p', '--force', '--output-format', 'stream-json']
  if (resume !== undefined) {
    if (!validID(resume)) throw Error('无法确认原会话 ID，请新建会话')
    argv.push('--resume=' + resume)
  }
  // Keep flag-like prompts from changing the selected session or other options.
  if (text.startsWith('-')) argv.push('--')
  argv.push(text)
  let nativeID, result, failure
  let body = ''
  function line(raw) {
    if (failure || result || !raw.trim()) return
    let event
    try {
      event = JSON.parse(raw)
    } catch {
      // Login banners and CLI diagnostics are not chat messages.
      return
    }
    if (!event || typeof event !== 'object') return
    if (event.type === 'error' || event.is_error || /^error/.test(event.subtype)) {
      failure = '远端 Cursor 执行失败，请在远端终端检查登录状态和项目权限'
      return
    }
    if (
      !['assistant', 'tool_call', 'result'].includes(event.type) &&
      !(event.type === 'system' && event.subtype === 'init')
    )
      return
    const id = event.session_id
    if (id !== undefined) {
      if (!validID(id) || (resume && id !== resume) || (nativeID && id !== nativeID))
        throw Error('远端 Cursor 返回了不匹配的会话 ID，已中止。请新建会话')
      if (!nativeID) {
        bind(id)
        nativeID = id
      }
    }
    if (event.type === 'assistant') {
      const content = event.message?.content
      const chunk = Array.isArray(content)
        ? content
            .filter((p) => p?.type === 'text' && typeof p.text === 'string')
            .map((p) => p.text)
            .join('')
        : typeof content === 'string'
          ? content
          : ''
      if (chunk) {
        body += chunk
        if (nativeID) emit({ type: 'text', text: chunk })
      }
    }
    if (nativeID && event.type === 'tool_call') {
      const name = Object.keys(event.tool_call || {})[0]
      if (name && typeof event.call_id === 'string' && event.call_id) {
        const call = event.tool_call[name]
        emit({
          type: 'tool',
          id: event.call_id.slice(0, 200),
          name: name.slice(0, 80).replace(/ToolCall$/, ''),
          status:
            call?.result?.error || call?.error
              ? 'error'
              : event.subtype === 'completed'
                ? 'completed'
                : 'running',
        })
      }
    }
    // The result is a final snapshot, often a duplicate of streamed output.
    if (event.type === 'result') result = event
  }
  function finish(code) {
    if (failure) throw Error(failure)
    if (code !== 0)
      throw Error('远端 Cursor 未正常退出，请在终端检查 cursor-agent 版本、登录和项目权限')
    if (!nativeID || !result)
      throw Error('未收到完整的 Cursor 会话结果，请检查 CLI 的 stream-json 支持并核对执行状态')
    const answer = typeof result.result === 'string' && result.result.trim() ? result.result : body
    if (!answer.trim()) throw Error('远端 Cursor 没有返回文本，请核对远端会话')
    return answer
  }
  return { argv, line, finish }
}

module.exports = { cursorTurn }
