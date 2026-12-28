// Keep text, explicitly streamed reasoning and parallel tools in the same
// chronological part format used by the OpenCode transcript.
export function createCliTurn({ mode, model }, started = Date.now()) {
  const parts = []
  const tools = new Map()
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
      closeThought()
      phase = 'working'
      let tool = tools.get(event.id)
      if (!tool) {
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
      if (event.plan) info.hasPlan = true
      if (event.todos?.length) {
        const count = event.todos.filter((t) => t.status === 'completed').length
        state.title = count + '/' + event.todos.length
        state.output = event.todos
          .map((t) => (t.status === 'completed' ? '✓ ' : '· ') + t.content)
          .join('\n')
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
      tail = value.slice(prior.length)
    }
    // A plan can start with prose before createPlan. When the CLI includes
    // that prefix in its final answer it belongs with the result, too.
    if (tail !== answer) info.includesEarlierText = true
    if (last?.type === 'text') {
      if (tail.trim() !== last.text.trim()) last.text = tail
    } else if (tail.trim()) parts.push({ type: 'text', text: tail })
  }
  function activity() {
    const active = [...tools.values()].filter((p) => p.state.status === 'running')
    return { phase, tool: active.at(-1), count: active.length }
  }
  return { parts, info, receive, finish, activity }
}
