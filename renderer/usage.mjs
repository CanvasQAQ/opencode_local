const valid = (n) => Number.isFinite(n) && n >= 0
const count = (n) => (valid(n) ? n : 0)

function breakdown(tokens) {
  const input = count(tokens?.input)
  const output = count(tokens?.output)
  const reasoning = count(tokens?.reasoning)
  const read = count(tokens?.cache?.read)
  const write = count(tokens?.cache?.write)
  const total = count(tokens?.total) || input + output + reasoning + read + write
  return { total, input, output, reasoning, read, write }
}

// Same token categories as OpenCode 1.x. Never look up missing prices online.
function estimate(tokens, rates) {
  if (!rates || !tokens) return null
  const { total, input, output, reasoning, read, write } = breakdown(tokens)
  if (!total || !(input + output + reasoning + read + write)) return null
  const context = input + read + write
  const tier = rates.tiers
    ?.filter((r) => r.tier?.type === 'context' && context > r.tier.size)
    .sort((a, b) => b.tier.size - a.tier.size)[0]
  const price =
    tier ?? ((context > 200000 && (rates.experimentalOver200K ?? rates.context_over_200k)) || rates)
  let cost = 0
  for (const [amount, rate] of [
    [input, price.input],
    [output + reasoning, price.output],
    [read, price.cache?.read ?? price.cache_read],
    [write, price.cache?.write ?? price.cache_write],
  ]) {
    if (!amount) continue
    if (!valid(rate)) return null
    cost += amount * rate
  }
  return cost / 1e6
}

export function contextUsage(d, id, selected) {
  let last,
    compacted = false
  const rows = d.message[id] || []
  const revert = d.session.find((s) => s.id === id)?.revert?.messageID
  const end = revert ? rows.findIndex((m) => m.id === revert) : -1
  for (let i = (end < 0 ? rows.length : end) - 1; i >= 0; i--) {
    const m = rows[i]
    if (m.summary || d.part[m.id]?.some((p) => p.type === 'compaction')) {
      compacted = true
      break
    }
    if (m.role === 'assistant' && breakdown(m.tokens).total) {
      last = m
      break
    }
  }
  const tokens = breakdown(last?.tokens)
  const model =
    selected || (last && d.models.find((m) => m.key === last.providerID + '/' + last.modelID))
  const limit = count(model?.limit?.context)
  return {
    tokens,
    limit,
    compacted,
    outputLimit: count(model?.limit?.output),
    percent: limit && tokens.total ? (tokens.total / limit) * 100 : null,
  }
}

export function sessionCost(d, id) {
  const models = new Map(d.models.map((m) => [m.key, m]))
  const sessions = new Map(d.session.map((s) => [s.id, s]))
  const children = new Map()
  for (const s of d.session) {
    if (!s.parentID) continue
    if (!children.has(s.parentID)) children.set(s.parentID, [])
    children.get(s.parentID).push(s.id)
  }
  const modelOf = (m) => models.get(m.providerID + '/' + m.modelID)
  const seen = new Set()
  let sum = 0,
    partial = false,
    estimated = false,
    known = false
  function add(key) {
    if (seen.has(key)) return
    seen.add(key)
    const reported = sessions.get(key)?.cost
    const messages = d.message[key] || []
    if (valid(reported) && reported > 0) {
      known = true
      sum += reported
    } else {
      let measured = false
      for (const m of messages) {
        if (m.role !== 'assistant') continue
        let price = m.cost
        if (!valid(price) || !price) {
          if (!breakdown(m.tokens).total) continue
          price = estimate(m.tokens, modelOf(m)?.cost)
          if (price > 0) estimated = true
        }
        if (valid(price)) {
          measured = true
          sum += price
        } else partial = true
      }
      if (measured) known = true
      if (!d.loaded[key] && (key !== id || measured)) partial = true
    }
    for (const child of children.get(key) || []) add(child)
  }
  if (id) add(id)
  return {
    children: Math.max(0, seen.size - 1),
    cost: known ? sum : null,
    partial,
    estimated,
  }
}
