'use strict'

const { cursor, validCursorModel } = require('./engines.cjs')
const { excerpt, toolEvent } = require('./cursor-tools.cjs')

const validID = (id) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(id)

function turnArgs({ text, resume, mode = 'agent', model = '', capabilities }) {
  // --force includes workspace trust and auto-approves tools in print mode.
  const argv = ['cursor-agent', '-p', '--force', '--output-format', 'stream-json']
  if (capabilities?.partial !== false) argv.push('--stream-partial-output')
  if (!cursor.modes.some((m) => m.value === mode)) throw Error('Cursor 模式无效')
  if (mode !== 'agent') {
    if (capabilities?.modes === false)
      throw Error('当前 Cursor CLI 不支持模式选择，请切换到 Agent 或更新 CLI')
    argv.push('--mode=' + mode)
  }
  if (model !== '') {
    if (!validCursorModel(model)) throw Error('Cursor 模型 ID 无效')
    if (capabilities?.model === false)
      throw Error('当前 Cursor CLI 不支持指定模型，请选择默认模型或更新 CLI')
    argv.push('--model', model)
  }
  if (resume !== undefined) {
    if (!validID(resume)) throw Error('无法确认原会话 ID，请新建会话')
    argv.push('--resume=' + resume)
  }
  // Keep flag-like prompts from changing the selected session or other options.
  if (text.startsWith('-')) argv.push('--')
  argv.push(text)
  return argv
}

// Only return known, actionable messages. Errors can contain account details,
// request headers or the full command line including the prompt.
function cursorIssue(message) {
  if (typeof message !== 'string') return
  const text = message.slice(0, 4096).replace(/[_-]/g, ' ')
  if (
    /not (?:logged|signed) in|unauthenticated|login required|authentication (?:required|failed)|invalid api key|please log in|unauthorized/i.test(
      text,
    )
  )
    return '请在远端终端登录 Cursor，再重试'
  if (/unknown (?:option|argument)|unrecognized (?:option|argument)|unsupported flag/i.test(text))
    return '远端 Cursor CLI 不支持所选参数，请刷新模型列表或检查 CLI 版本'
  if (
    /invalid model|unknown model|model.{0,96}(?:not (?:found|available|supported|allowed|enabled)|unavailable|does not exist)|access to (?:this )?model/i.test(
      text,
    )
  )
    return '所选 Cursor 模型不可用，请刷新模型列表或切换到默认模型'
  if (/rate limit|too many requests/i.test(text)) return '远端 Cursor 请求过于频繁，请稍后再试'
  if (/quota|usage limit|spending limit/i.test(text))
    return '远端 Cursor 用量已达上限，请检查账号用量'
  if (/context (?:length|window).{0,35}(?:exceed|full|limit)|too many tokens/i.test(text))
    return '当前会话超出上下文限制，请缩短消息或新建会话'
}

function metadata(event) {
  const data = { type: 'metadata' }
  const model = excerpt(event.model ?? event.model_id, 150)
  if (model) data.model = model
  const u = event.usage
  if (u) {
    const tokens = {
      input: u.inputTokens ?? u.input_tokens,
      output: u.outputTokens ?? u.output_tokens,
      read: u.cacheReadTokens ?? u.cache_read_input_tokens ?? u.cache_read_tokens,
      write: u.cacheWriteTokens ?? u.cache_creation_input_tokens ?? u.cache_write_tokens,
      reasoning: u.reasoningTokens ?? u.reasoning_tokens,
      total: u.totalTokens ?? u.total_tokens,
    }
    for (const [key, value] of Object.entries(tokens))
      if (!Number.isSafeInteger(value) || value < 0) delete tokens[key]
    if (Object.keys(tokens).length) data.tokens = tokens
  }
  if (Number.isSafeInteger(event.duration_ms) && event.duration_ms >= 0)
    data.duration = event.duration_ms
  if (Object.keys(data).length > 1) return data
}

// A stream may contain deltas, a buffered copy just before each tool call,
// and another full copy before result. Never deduplicate ordinary deltas by
// content: repeated words, whitespace and code indentation are significant.
function streamText() {
  let body = ''
  let segment = ''
  let streaming = false
  return {
    get body() {
      return body
    },
    boundary() {
      segment = ''
    },
    append(event) {
      const content = event.message?.content
      let next = Array.isArray(content)
        ? content
            .filter((p) => p?.type === 'text' && typeof p.text === 'string')
            .map((p) => p.text)
            .join('')
        : typeof content === 'string'
          ? content
          : ''
      if (!next) return ''
      const delta = event.timestamp_ms != null && !event.model_call_id
      if (delta) streaming = true
      if (!delta && body) {
        if (next.startsWith(body)) next = next.slice(body.length)
        else if (segment && next.startsWith(segment)) next = next.slice(segment.length)
        else if ((streaming || event.model_call_id) && body.endsWith(next)) return ''
      }
      segment += next
      body += next
      return next
    },
  }
}

// One process per prompt. Only accept IDs reported by this project's CLI,
// never the most recent chat in a directory shared by several conversations.
function cursorTurn(options) {
  const { resume, bind, emit } = options
  const argv = turnArgs(options)
  let nativeID, result, failure
  const text = streamText()
  const tools = new Map()
  const plans = new Map()
  const pending = []
  function send(event) {
    if (!event) return
    if (nativeID) emit(event)
    else if (pending.length < 512) pending.push(event)
  }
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
    if (
      event.type !== 'tool_call' &&
      (event.type === 'error' || event.is_error || /^(?:error|failed|failure)/.test(event.subtype))
    ) {
      failure =
        [
          event.error?.code,
          event.error?.message,
          event.error,
          event.message,
          event.subtype,
          event.result,
        ]
          .map(cursorIssue)
          .find(Boolean) || '远端 Cursor 执行失败，请在远端终端检查登录状态和项目权限'
      return
    }
    if (
      !['assistant', 'thinking', 'tool_call', 'result'].includes(event.type) &&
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
        for (const item of pending) emit(item)
        pending.length = 0
      }
    }
    if (event.type === 'system' || event.type === 'result') send(metadata(event))
    if (event.type === 'assistant') {
      const chunk = text.append(event)
      if (chunk) send({ type: 'text', text: chunk })
    } else if (event.type === 'thinking') {
      text.boundary()
      send({
        type: 'thinking',
        done: event.subtype === 'completed',
        text: typeof event.text === 'string' ? event.text.slice(0, 16384) : '',
      })
    } else if (event.type === 'tool_call') {
      const tool = toolEvent(event, tools)
      if (tool) {
        if (tool.plan) plans.set(tool.id, tool.plan.trim())
        if (tool.status === 'error') plans.delete(tool.id)
        text.boundary()
        send(tool)
      }
    } else if (event.type === 'result') result = event
  }
  function finish(code) {
    if (failure) throw Error(failure)
    if (code !== 0)
      throw Error('远端 Cursor 未正常退出，请在终端检查 cursor-agent 版本、登录和项目权限')
    if (!nativeID || !result)
      throw Error('未收到完整的 Cursor 会话结果，请检查 CLI 的 stream-json 支持并核对执行状态')
    let answer =
      typeof result.result === 'string' && result.result.trim() ? result.result : text.body
    for (const plan of plans.values()) {
      if (!answer.includes(plan) && !text.body.includes(plan))
        answer = [answer.trimEnd(), plan].filter(Boolean).join('\n\n')
    }
    if (!answer.trim()) throw Error('远端 Cursor 没有返回文本，请核对远端会话')
    return answer
  }
  return { argv, line, finish }
}

module.exports = { cursorTurn, cursorIssue }
