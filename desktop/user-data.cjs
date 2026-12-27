'use strict'
const { existsSync } = require('node:fs')
const path = require('node:path')

function hasSettings(dir) {
  // Electron creates directories on launch. A cache alone cannot identify a
  // workspace either, since its host and project IDs come from profiles.json.
  return (
    existsSync(path.join(dir, 'profiles.json')) ||
    existsSync(path.join(dir, 'plugins', 'index.json')) ||
    existsSync(path.join(dir, 'permission.chamber-plugin'))
  )
}

function useExistingUserData(app, platform = process.platform) {
  const root = app.getPath('appData')
  const current = app.getPath('userData')
  const displayName = app.name
  if (
    app.commandLine.hasSwitch('user-data-dir') ||
    current !== path.join(root, displayName) ||
    hasSettings(current)
  )
    return

  // Reuse the entire installation in place, including any SQLite WAL files.
  // OpenCode Local itself reused Chamber Local when it had no settings yet.
  for (const name of ['OpenCode Local', 'Chamber Local']) {
    const dir = path.join(root, name)
    if (!hasSettings(dir)) continue
    app.setPath('userData', dir)
    if (platform === 'darwin') {
      // Electron selects the Keychain service for encrypted prefixes before ready.
      app.setName(name)
      app.once('will-finish-launching', () => app.setName(displayName))
    }
    return
  }
}

module.exports = { useExistingUserData }
