const test = require('node:test')
const assert = require('node:assert/strict')
const { parsePath, findPaths } = require('../renderer/chat-paths.mjs')
const root = '/work/demo'

test('link targets retain their spelling, escapes and source location', () => {
  const raw = 'file:///work/demo/子目录/hello%20%23%2520.ts#L12-L19'
  assert.deepEqual(parsePath(raw, root, 'link'), {
    raw,
    path: '子目录/hello #%20.ts',
    absolute: root + '/子目录/hello #%20.ts',
    relative: '子目录/hello #%20.ts',
    line: 12,
    image: false,
  })
  for (const suffix of [':12:5', ':12', '#L12', '#12', '#L12C5']) {
    const item = parsePath('src/app.jsx' + suffix, root, 'code')
    assert.equal(item.line, 12)
    assert.equal(item.path, 'src/app.jsx')
  }
  assert.equal(parsePath('My Files/说明.md#details', root, 'link').path, 'My Files/说明.md')
  assert.equal(parsePath('输出 目录/图 1.png', root, 'code').path, '输出 目录/图 1.png')
  assert.equal(parsePath('/etc/hosts', root, 'code').path, '/etc/hosts')
})

test('project boundaries use complete normalized Linux components', () => {
  for (const [raw, directory, path, relative] of [
    ['../demo2/chart.png', root, '/work/demo2/chart.png', ''],
    ['/work/demo/../demo2/chart.png', root, '/work/demo2/chart.png', ''],
    ['/work/demo-2/results/plot.png', root, '/work/demo-2/results/plot.png', ''],
    ['./docs/../README.md', root + '/', 'README.md', 'README.md'],
    ['/work/demo//src/a.ts', root, 'src/a.ts', 'src/a.ts'],
    ['/tmp/image.png', '/', 'tmp/image.png', 'tmp/image.png'],
  ]) {
    const item = parsePath(raw, directory)
    assert.equal(item.path, path)
    assert.equal(item.relative, relative)
  }
})

test('image previews are limited to the supported raster formats', () => {
  for (const ext of ['png', 'Jpg', 'JPEG', 'gif', 'WEBP'])
    assert.equal(parsePath('/tmp/结果 1.' + ext, root).image, true)
  for (const ext of ['svg', 'html', 'png.txt', 'avif', 'bmp'])
    assert.equal(parsePath('public/foo.' + ext, root).image, false)
})

test('plain text offsets match original UTF-16 spans, including spaced Linux names', () => {
  const text =
    '📝 参考：src/main.ts:23:5、README.md 和（.env.local）。\n结果 “/tmp/输出 目录/图片 1.png”，见 ./docs/说明.md。'
  const items = findPaths(text, root)
  assert.deepEqual(
    items.map((item) => item.raw),
    ['src/main.ts:23:5', 'README.md', '.env.local', '/tmp/输出 目录/图片 1.png', './docs/说明.md'],
  )
  for (const item of items) assert.equal(text.slice(item.start, item.end), item.raw)
  assert.equal(items[0].line, 23)
  assert.equal(items[3].relative, '')
  assert.equal(items[3].image, true)
})

test('Chinese location words can touch paths without swallowing real directory names', () => {
  const text =
    '已保存到/tmp/report.png，图片在/home/me/test.png。另见./资料/例子.png、资料/例子.png。结果在/tmp/输出 +#/生成图 #1.png'
  const items = findPaths(text, root)
  assert.deepEqual(
    items.map((item) => text.slice(item.start, item.end)),
    [
      '/tmp/report.png',
      '/home/me/test.png',
      './资料/例子.png',
      '资料/例子.png',
      '/tmp/输出 +#/生成图 #1.png',
    ],
  )
  assert.equal(items[0].absolute, '/tmp/report.png')
  assert.equal(items[1].relative, '')
  assert.deepEqual(findPaths('图片在//example.com/result.png', root), [])
  assert.deepEqual(
    findPaths('src/one.js,src/two.js', root).map((p) => p.raw),
    ['src/one.js', 'src/two.js'],
  )
})

test('external URLs and their tails are never treated as remote filesystem images', () => {
  for (const value of [
    'https://site.test/path/a.png?url=/tmp/demo.png',
    'http://127.0.0.1:4096/img.png#L1',
    'https://site.test/path(foo.png)/b.png',
    'https://site.test/截图（旧）/b.png',
    'https://site.test/data?items=1,/tmp/ignored.png',
    '//cdn.example.com/assets/a.png',
    'cdn.example.com/assets/a.png',
    'file://remote/tmp/demo.png',
    'file:////remote/tmp/demo.png',
    '%2f%2fremote/a.png',
    'https%3A%2F%2Fhost%2Ffoo.png',
    'javascript:123',
    'javascript:alert(1)',
    'javascript%3Aexample.png',
    'sandbox:/tmp/foo.png',
    'data:image/png;base64,abc',
    'mailto:a@example.com',
    'ftp://host/path.png',
    'alice@server:/home/a.png',
    '~/image.png',
    'a@b.com',
    'foo\\bar.png',
    'foo%00bar.png',
    'foo%0Dbar.png',
  ]) {
    for (const kind of ['text', 'code', 'link'])
      assert.equal(parsePath(value, root, kind), null, value)
    assert.deepEqual(findPaths('链接：' + value + '。', root), [], value)
  }
})

test('skip invalid input, commands and ambiguous file-like words', () => {
  for (const raw of [null, '', 32, ' ', 'a\nb.png', 'a\u202eb.png', 'a'.repeat(4097) + '.png'])
    assert.equal(parsePath(raw, root, 'link'), null)
  for (const raw of [
    'git add README.md',
    'cat /tmp/demo.png',
    'node index.js',
    'rm -rf src/out.png',
  ]) {
    assert.equal(parsePath(raw, root, 'code'), null)
    assert.deepEqual(findPaths(raw, root), [])
  }
  assert.deepEqual(
    findPaths(
      'node.js console.log image/png .png v1.2.3 127.0.0.1 a@example.org example.com',
      root,
    ),
    [],
  )
  assert.deepEqual(
    findPaths('x'.repeat(100000) + '.png。src/main.py', root).map((p) => p.raw),
    ['src/main.py'],
  )
})
