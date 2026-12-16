const { normalizeRules } = require('./rules.cjs')

async function preferences({ profileID, directory, digest }, rules) {
  const result = await window.desktop.plugin({
    action: 'settings',
    id: profileID,
    directory,
    digest,
    value: rules && normalizeRules({ ...rules, enabled: false }),
  })
  if (result?.error) throw Error(result.error)
  const { value, legacy } = result
  return {
    rules: normalizeRules(value || { reviewCommands: legacy?.reviewCommands }),
    legacy:
      !value && legacy
        ? { commands: legacy.commands || [], directories: legacy.directories || [] }
        : null,
  }
}
module.exports = { preferences }
