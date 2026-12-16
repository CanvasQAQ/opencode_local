const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { compile } = require('tailwindcss')
const { hashes } = require('../vendor/manifest.json')

const root = 'vendor/openchamber/packages/ui/src/'
const themes = ['light', 'dark'].map(
  (mode) => root + 'lib/theme/themes/openchamber-' + mode + '.json',
)
const controls = ['button', 'input'].map((name) => root + 'components/ui/' + name + '.tsx')

// Changes to these upstream sources require a fresh review before bundling.
function reviewed(file) {
  const source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  if (createHash('sha256').update(source).digest('hex') !== hashes[file])
    throw Error('Review changed OpenChamber UI source: ' + file)
  return source
}

function palette(file) {
  const { surface, primary, interactive, status, chat, markdown, syntax } = JSON.parse(
    reviewed(file),
  ).colors
  const colors = {
    bg: surface.background,
    text: surface.foreground,
    panel: surface.muted,
    muted: surface.mutedForeground,
    elevated: surface.elevated,
    accent: primary.base,
    danger: status.error,
    success: status.success,
    info: status.info,
    border: interactive.border,
    hover: interactive.hover,
    select: interactive.selection,
    'interactive-active': interactive.active,
    'interactive-focus-ring': interactive.focusRing,
    'user-message': chat.userMessageBackground,
    link: markdown.link,
    'inline-code': markdown.inlineCode,
    'inline-code-bg': markdown.inlineCodeBackground,
    keyword: syntax.base.keyword,
    string: syntax.base.string,
    fn: syntax.base.function,
  }
  const selector = file === themes[0] ? ':root' : ':root[data-theme="dark"]'
  return (
    selector +
    '{' +
    Object.entries(colors)
      .map(([name, value]) => {
        if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) throw Error('Invalid theme color: ' + name)
        return '--' + name + ':' + value + ';'
      })
      .join('') +
    '}'
  )
}

async function styles(file) {
  reviewed(root + 'components/ui/slot.tsx')
  reviewed(root + 'lib/utils.ts')
  // Only the two components' static class lists. No global reset or app-wide scan.
  const classes = controls.flatMap((file) =>
    Array.from(reviewed(file).matchAll(/"([^"\n]+)"/g), (m) => m[1].split(/\s+/)).flat(),
  )
  const compiler = await compile(
    fs.readFileSync(require.resolve('tailwindcss/theme.css'), 'utf8') +
      fs.readFileSync(file, 'utf8'),
  )
  return themes.map(palette).join('\n') + compiler.build(classes)
}

module.exports = { styles, themes }
