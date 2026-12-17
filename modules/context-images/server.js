'use strict'

async function activateServer(input, settings) {
  const omitted = '[历史图片已省略]'

  function limitFor(model) {
    const id = model?.modelID ?? model?.id
    if (!model?.providerID || !id) return
    const limit = settings?.limits?.[model.providerID + '/' + id]
    if (Number.isSafeInteger(limit) && limit > 0) return limit
  }

  function isImage(file) {
    return file.type === 'file' && !file.ignored && /^image\//i.test(file.mime)
  }

  return {
    // Only reject a new, oversized submission. Previously saved turns must stay recoverable.
    async 'chat.message'(request, { message, parts }) {
      const limit = limitFor(message?.model ?? request.model)
      if (!limit) return
      // File references can expand to synthetic images after the client submits.
      // Include those in the transform without rejecting an accepted prompt.
      const count = parts.filter((part) => !part.synthetic && isImage(part)).length
      if (count > limit)
        throw Error(
          `本次有 ${count} 张图片，当前模型每次最多发送 ${limit} 张。请减少图片或分批发送。`,
        )
    },

    async 'experimental.chat.messages.transform'(request, { messages }) {
      const model = request.model ?? messages.findLast((m) => m.info.role === 'user')?.info.model
      let remaining = limitFor(model)
      if (!remaining) return

      // The server rebuilds history on every tool step. Spend the budget newest first.
      function omit(file) {
        if (!isImage(file)) return false
        if (!remaining) return true
        remaining--
        return false
      }

      function trim(part, role) {
        if (role === 'user' && omit(part)) {
          const { id, sessionID, messageID } = part
          return { id, sessionID, messageID, type: 'text', synthetic: true, text: omitted }
        }
        if (role !== 'assistant' || part.type !== 'tool') return part
        const { state } = part
        if (state.status !== 'completed' || state.time?.compacted || !state.attachments?.length)
          return part
        const attachments = state.attachments
          .toReversed()
          .filter((file) => !omit(file))
          .reverse()
        if (attachments.length === state.attachments.length) return part
        const output = state.output || (attachments.length ? '' : omitted)
        return { ...part, state: { ...state, output, attachments } }
      }

      // OpenCode reads this same array after the hook. Replace changed entries only,
      // keeping the original message, parts and tool states intact.
      for (let i = messages.length - 1; i >= 0; i--) {
        const { info, parts } = messages[i]
        if (info.error && info.error.name !== 'MessageAbortedError') continue
        let next = parts
        for (let j = parts.length - 1; j >= 0; j--) {
          const part = trim(parts[j], info.role)
          if (part === parts[j]) continue
          if (next === parts) next = parts.slice()
          next[j] = part
        }
        if (next !== parts) messages[i] = { ...messages[i], parts: next }
      }
    },
  }
}
