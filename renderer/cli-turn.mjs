// Keep text, explicitly streamed reasoning and parallel tools in the same
// chronological part format used by the OpenCode transcript.
export function createCliTurn({ mode, model }, started = Date.now()) {
  const parts = []
  const tools = new Map()
  const plans = new Set()
  const taskLists = new Map()
  const info = { mode, model, started, toolCount: 0 }
  let phase = 'starting'
  let thought
  function closeThought() {
    if (!thought) return
    thought.time.end = Date.now()
    thought.closed = true
    thought = null
  }
  function receive(event) {
    if (event.type === 'ready') phase = 'working'
    if (event.type === 'metadata') {
      if (event.model) info.actualModel = event.model
      if (event.tokens) info.tokens = event.tokens
      if (event.duration != null) info.duration = event.duration
    }
    if (event.type === 'thinking') {
      if (!thought && (!event.done || event.text)) {
        thought = { type: 'reasoning', text: '', time: { start: Date.now() } }
        parts.push(thought)
      }
      if (event.text && thought && thought.text.length < 32768) {
        if (event.done && event.text.startsWith(thought.text))
          thought.text = event.text.slice(0, 32768)
        else thought.text += event.text.slice(0, 32768 - thought.text.length)
      }
      if (event.done) closeThought()
      phase = thought ? 'thinking' : 'working'
    }
    if (event.type === 'text') {
      closeThought()
      phase = 'writing'
      const last = parts.at(-1)
      if (last?.type === 'text') last.text += event.text
      else parts.push({ type: 'text', text: event.text })
    }
    if (event.type === 'tool') {
      let tool = tools.get(event.id)
      if (!tool) {
        // An existing parallel call can finish during the next thought or
        // answer. Its update belongs to the original part, not a new phase.
        closeThought()
        phase = 'working'
        tool = { type: 'tool', id: event.id, tool: event.name, state: {} }
        parts.push(tool)
        tools.set(event.id, tool)
        info.toolCount = tools.size
      }
      const state = tool.state
      state.status = event.status
      if (event.input) state.input = { ...state.input, ...event.input }
      if (event.output) state.output = event.output
      state.title =
        state.input?.command ||
        state.input?.query ||
        state.input?.filePath ||
        state.input?.tool ||
        state.input?.description ||
        state.title
      if (event.plan) {
        plans.add(tool)
        info.hasPlan = true
      }
      if (state.status === 'error' && /^create_?plan$/i.test(tool.tool)) {
        plans.delete(tool)
        info.hasPlan = plans.size > 0
      }
      if (event.todos) taskLists.set(tool, event.todos)
      const todos = taskLists.get(tool)
      if (todos) {
        if (state.status === 'error' || !todos.length) {
          state.title = state.input?.description
          state.output = event.output
        } else {
          const count = todos.filter((t) => t.status === 'completed').length
          state.title = count + '/' + todos.length
          state.output = todos
            .map((t) => (t.status === 'completed' ? '✓ ' : '· ') + t.content)
            .join('\n')
        }
      }
      if (state.input?.filePath && /^(read|write|edit|apply|replace|multiEdit)/i.test(tool.tool))
        tool.file = state.input.filePath
      tool.summaryOnly = !state.input && !state.output
    }
  }
  function finish(answer, stopped = false) {
    closeThought()
    info.duration ??= Math.max(0, Date.now() - started)
    for (const tool of tools.values())
      if (tool.state.status === 'running')
        tool.state.status = stopped ? 'stopped' : answer ? 'ended' : 'error'
    if (!answer) return
    // Some CLIs return the whole turn, others just the last message. Keep
    // earlier explanations next to their tools and correct the last block.
    const texts = parts.filter((p) => p.type === 'text')
    const last = parts.at(-1)
    if (texts.at(-1)?.text.trim() === answer.trim()) return
    let tail = answer
    const prefix = []
    // The final response may join earlier blocks with newlines that weren't
    // part of any delta. Strip a prefix only when all preceding blocks match.
    for (const block of texts) {
      if (block === last) break
      const prior = block.text.trim()
      if (!prior) continue
      const value = tail.trimStart()
      if (!value.startsWith(prior)) {
        tail = answer
        break
      }
      const size = tail.length - value.length + prior.length
      prefix.push([block, tail.slice(0, size)])
      tail = tail.slice(size)
    }
    // A plan can start with prose before createPlan. When the CLI includes
    // that prefix in its final answer it belongs with the result, too.
    if (tail !== answer) {
      // Keep the exact separators from the confirmed Markdown for copy,
      // handoff and offline replay, without replacing the streamed parts.
      info.includesEarlierText = true
      for (const [block, text] of prefix) block.text = text
    }
    if (last?.type === 'text') {
      last.text = tail
    } else if (tail.trim()) parts.push({ type: 'text', text: tail })
  }
  function activity() {
    const active = [...tools.values()].filter((p) => p.state.status === 'running')
    return { phase, tool: active.at(-1), count: active.length }
  }
  // A started update is provisional. Keep the previous list available if
  // the call fails, even when several calls finish out of order.
  function todos() {
    let latest
    for (const [tool, items] of taskLists)
      if (!['error', 'stopped'].includes(tool.state.status)) latest = items
    return latest
  }
  return { parts, info, receive, finish, activity, todos }
}
