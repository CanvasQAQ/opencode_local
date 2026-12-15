const fs = require('node:fs')
const path = require('node:path')
const esbuild = require('esbuild')
const ui = path.resolve('vendor/openchamber/packages/ui/src')
const offline = path.resolve('renderer/offline.js')
// Only package method/path templates, never the SDK's HTTP client.
const sdk = fs.readFileSync('node_modules/@opencode-ai/sdk/dist/v2/gen/sdk.gen.js', 'utf8')
const routes = [...sdk.matchAll(/\.(get|post|put|delete|patch)\(\{\s*url: "([^"]+)"/g)].map(
  ([, method, path]) => method.toUpperCase() + ' ' + path,
)
if (routes.length !== sdk.match(/url: "/g).length) throw Error('Check SDK route templates')
async function build() {
  const result = await esbuild.build({
    plugins: [
      {
        name: 'offline',
        setup(b) {
          b.onResolve({ filter: /^(?:@\/lib\/(?:url|desktop)|\.\/markdown-worker)$/ }, () => ({
            path: offline,
          }))
        },
      },
    ],
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
    entryPoints: ['renderer/main.jsx'],
    outfile: 'build/app.js',
    bundle: true,
    minify: true,
    jsx: 'automatic',
    alias: { '@': ui },
    legalComments: 'external',
    target: 'chrome130',
    metafile: true,
    define: { __SERVER_ROUTES__: JSON.stringify(routes), 'process.env.NODE_ENV': '"production"' },
  })
  const imports = Object.keys(result.metafile.inputs).filter((p) =>
    p.startsWith('vendor/openchamber/'),
  )
  if (
    !imports.length ||
    imports.some((p) =>
      /relay|tunnel|runtime-fetch|updater|cloudflare|push-notifications|guest|oauth/i.test(p),
    )
  )
    throw Error('Blocked upstream feature')
  fs.copyFileSync('renderer/index.html', 'build/index.html')
  fs.writeFileSync(
    'build/OpenChamber-LICENSE.txt',
    fs.readFileSync('vendor/openchamber/LICENSE', 'utf8') +
      '\nOpenChamber v1.24.2 614d7f76e581a132a86575c03d3fa9aad5e624b6\n' +
      imports.join('\n'),
  )
  console.log('OpenChamber source modules:', imports.length)
}
build().catch(() => (process.exitCode = 1))
