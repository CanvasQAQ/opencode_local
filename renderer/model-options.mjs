const levels = new Map([
  ['none', '关闭'],
  ['minimal', '最低'],
  ['low', '低'],
  ['medium', '中'],
  ['high', '高'],
  ['xhigh', '极高'],
  ['max', '最高'],
])

export function effortOptions(model) {
  const values = new Set(Object.keys(model?.variants || {}))
  values.delete('')
  if (!values.size) return []
  const options = [{ value: '', label: '默认' }]
  for (const [value, label] of levels) {
    if (values.delete(value)) options.push({ value, label })
  }
  for (const value of values) options.push({ value, label: value })
  return options
}

export function modelGroups(models, query = '', discovery) {
  const manual = query.trim()
  const search = manual.toLowerCase()
  const words = search.split(/\s+/)
  // Preserve catalog order within each match tier. Enter picks the first row.
  const exact = [],
    ids = [],
    names = [],
    other = []
  const matched = new Set()
  for (const model of models) {
    const name = model.name || model.key
    if (search) {
      const text = [name, model.key, model.id, model.providerName, model.providerID]
        .join(' ')
        .toLowerCase()
      if (!words.every((word) => text.includes(word))) continue
    }
    matched.add(model.key)
    if (search && model.key.toLowerCase() === search) exact.push({ model, name })
    else if (search && model.id?.toLowerCase() === search) ids.push({ model, name })
    else if (search && name.toLowerCase() === search) names.push({ model, name })
    else other.push({ model, name })
  }
  const groups = new Map()
  for (const item of [...exact, ...ids, ...names, ...other]) {
    const { model } = item
    // Cursor lists a separate ID for every effort. Show individual IDs only
    // when explicitly requested or when a search doesn't match their base.
    if (discovery && model.base && matched.has(model.base) && model.key.toLowerCase() !== search)
      continue
    const provider = model.providerID
    if (!groups.has(provider)) groups.set(provider, { provider, items: [] })
    groups.get(provider).items.push(item)
  }
  if (!groups.size && manual && discovery?.valid?.(manual)) {
    const item = { model: { key: manual }, name: '使用模型 ID「' + manual + '」' }
    return [{ provider: models[0]?.providerID || '', items: [item] }]
  }
  return [...groups.values()]
}
