const { normalizeRules } = require('./rules.cjs')

async function preferences({ profileID, directory, digest }, next) {
  const result = await window.desktop.plugin({
    action: 'settings',
    id: profileID,
    directory,
    digest,
    value: next && normalizeRules({ ...next, enabled: false }),
  })
  if (result?.error) throw Error(result.error)
  const { value, legacy } = result
  const rules = normalizeRules(value || { reviewCommands: legacy?.reviewCommands })
  // A first save from a card must not hide the optional legacy import.
  return {
    rules,
    legacy: legacy && {
      commands: (legacy.commands || []).filter((c) => !rules.commands.includes(c)),
      directories: (legacy.directories || []).filter((d) => !rules.directories.includes(d)),
    },
  }
}
module.exports = { preferences }
