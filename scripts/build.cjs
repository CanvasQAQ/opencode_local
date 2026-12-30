const fs = require('node:fs')
const path = require('node:path')
const esbuild = require('esbuild')
const { hashes } = require('../vendor/manifest.json')
const { styles, themes } = require('./openchamber.cjs')
const { buildConfig } = require('./build-config.cjs')
const { bundledPlugins } = require('./build-plugin.cjs')
const ui = path.resolve('vendor/openchamber/packages/ui/src')
const offline = path.resolve('renderer/offline.js')
// Only package method/path templates, never the SDK's HTTP client.
const sdk = fs.readFileSync('node_modules/@opencode-ai/sdk/dist/v2/gen/sdk.gen.js', 'utf8')
const routes = [...sdk.matchAll(/\.(get|post|put|delete|patch)\(\{\s*url: "([^"]+)"/g)].map(
  ([, method, path]) => method.toUpperCase() + ' ' + path,
)
if (routes.length !== sdk.match(/url: "/g).length) throw Error('Check SDK route templates')
async function build() {
  const { binaries, targets } = buildConfig(path.resolve(__dirname, '..'))
  const plugins = bundledPlugins(targets)
  const result = await esbuild.build({
    plugins: [
      {
        name: 'offline',
        setup(b) {
          b.onLoad({ filter: /openchamber\.css$/ }, async ({ path }) => ({
            loader: 'css',
            contents: await styles(path),
          }))
          b.onResolve({ filter: /^(?:@\/lib\/(?:url|desktop)|\.\/markdown-worker)$/ }, () => ({
            path: offline,
          }))
        },
      },
    ],
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.svg': 'dataurl' },
    entryPoints: ['renderer/main.jsx'],
    outfile: 'build/app.js',
    bundle: true,
    minify: true,
    write: false,
    jsx: 'automatic',
    alias: { '@': ui },
    legalComments: 'external',
    target: 'chrome130',
    metafile: true,
    define: { __SERVER_ROUTES__: JSON.stringify(routes), 'process.env.NODE_ENV': '"production"' },
  })
  const inputs = Object.keys(result.metafile.inputs)
  const imports = inputs.filter((p) => p.startsWith('vendor/openchamber/'))
  if (
    !imports.length ||
    inputs.some((p) => p.startsWith('upstream/') || p.startsWith('modules/')) ||
    imports.some((p) => !Object.hasOwn(hashes, p)) ||
    imports.some((p) =>
      /relay|tunnel|runtime-fetch|updater|cloudflare|push-notifications|guest|oauth/i.test(p),
    )
  )
    throw Error('Blocked upstream feature')
  fs.mkdirSync('build', { recursive: true })
  fs.writeFileSync('build/remote-binaries.json', JSON.stringify(binaries, null, 2) + '\n')
  fs.writeFileSync('build/bundled-plugins.json', JSON.stringify(plugins) + '\n')
  for (const output of result.outputFiles) fs.writeFileSync(output.path, output.contents)
  fs.copyFileSync('renderer/index.html', 'build/index.html')
  fs.writeFileSync(
    'build/OpenChamber-LICENSE.txt',
    fs.readFileSync('vendor/openchamber/LICENSE', 'utf8') +
      '\nOpenChamber v1.24.2 614d7f76e581a132a86575c03d3fa9aad5e624b6\n' +
      [...imports, ...themes].join('\n') +
      [
        'class-variance-authority/LICENSE',
        'clsx/license',
        'tailwind-merge/LICENSE.md',
        'tailwindcss/LICENSE',
      ]
        .map((name) => '\n\n' + name + '\n' + fs.readFileSync('node_modules/' + name, 'utf8'))
        .join(''),
  )
  console.log('OpenChamber source modules:', imports.length)
  console.log('预装插件:', targets.join(', ') || '无')
}
build().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
