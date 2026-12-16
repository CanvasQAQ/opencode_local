'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { Readable } = require('node:stream')
const { previewImage, checkImage, saveImage } = require('../desktop/chat-image.cjs')
const { createGateway } = require('../desktop/gateway.cjs')

const png = fs.readFileSync(path.join(__dirname, '../assets/icon.png'))
const data = 'data:image/png;base64,' + png.toString('base64')
function response(type, body, statusCode = 200, headers = {}) {
  const stream = Readable.from(Array.isArray(body) ? body : [Buffer.from(body)])
  return Object.assign(stream, { statusCode, headers: { 'content-type': type, ...headers } })
}

test('project image references resolve relative to the current Linux directory', async () => {
  const name = '图 1+#?%.png'
  for (const file of ['./out/' + name, '/demo/out/' + name]) {
    const read = (url) => {
      const route = new URL(url, 'http://localhost')
      assert.equal(decodeURIComponent(route.pathname), '/api/fs/read/out/' + name)
      assert.equal(route.searchParams.get('location[directory]'), '/demo')
      return response('image/png', png)
    }
    assert.deepEqual(await previewImage(read, '/demo', file), { url: data })
  }
})

test('external images use their own location with bounded legacy base64 fallback', async () => {
  const calls = []
  const read = (url) => {
    calls.push(new URL(url, 'http://localhost'))
    if (calls.length === 1) return response('text/html', '<html>Old UI</html>')
    return response(
      'application/json; charset=utf-8',
      JSON.stringify({
        type: 'text',
        encoding: 'base64',
        mimeType: 'image/png',
        content: png.toString('base64'),
      }),
    )
  }
  const directory = '/tmp/输出 +#'
  const name = '生成图 #1.png'
  assert.deepEqual(await previewImage(read, '/work', directory + '/' + name), { url: data })
  assert.equal(calls.length, 2)
  assert.equal(decodeURIComponent(calls[0].pathname), '/api/fs/read/' + name)
  assert.equal(calls[0].searchParams.get('location[directory]'), directory)
  assert.equal(calls[1].pathname, '/file/content')
  assert.deepEqual(Object.fromEntries(calls[1].searchParams), { directory, path: name })
})

test('bad image paths never reach the gateway, redirects and denied reads stop immediately', async () => {
  const never = () => assert.fail('unexpected read')
  for (const file of [
    'https://example.org/a.png',
    '//example.org/a.gif',
    'file:///tmp/a.jpg',
    'data:image/png;base64,.png',
    '../a.jpg',
    '/a/../b.png',
    'c:\\a.png',
    'a\0b.jpg',
    'a.svg',
    'a.html',
    'image',
    '',
    null,
  ])
    await assert.rejects(previewImage(never, '/demo', file), /路径无效/)
  await assert.rejects(previewImage(never, 'relative', 'a.jpg'), /路径无效/)
  for (const status of [206, 302, 401, 403]) {
    let reads = 0
    const read = () => {
      reads++
      return response('image/png', png, status)
    }
    await assert.rejects(previewImage(read, '/demo', '/tmp/a.png'))
    assert.equal(reads, 1)
  }
})

test('image previews reject malformed content, oversized frames, and streamed overflow', async () => {
  const large = Buffer.from(png)
  large.writeUInt32BE(9000, 16)
  large.writeUInt32BE(5000, 20)
  for (const [body, error] of [
    [response('image/png', '<svg>'), /格式/],
    [response('image/jpeg', png), /格式/],
    [response('image/png', large), /尺寸/],
    [response('image/png', png, 200, { 'content-length': '18000000' }), /16 MB/],
    [response('application/octet-stream', Array(17).fill(Buffer.alloc(1024 * 1024))), /16 MB/],
  ])
    await assert.rejects(
      previewImage(() => body, '/demo', 'a.png'),
      error,
    )
  for (const content of ['', 'invalid!', Buffer.from('no image').toString('base64')]) {
    const read = (url) =>
      url.startsWith('/file/content?')
        ? response('application/json', JSON.stringify({ content, encoding: 'base64' }))
        : response('text/plain', '', 404)
    await assert.rejects(previewImage(read, '/demo', 'a.png'), /格式/)
  }
})

test('attachment checks recognize raster headers and cap dimensions before rendering', () => {
  // These minimal headers exercise frame detection. Chromium handles actual decoding.
  for (const [kind, hex] of [
    ['jpeg', 'ffd8 ffe0 0004 0000 ffc2 000b 08 0001 0001 01 01 11 00 ffd9'],
    ['gif', '474946383961 0100 0100 800000'],
    ['webp', '52494646 16000000 57454250 56503858 0a000000 00000000 000000 000000'],
    ['webp', '52494646 16000000 57454250 5650384c 0a000000 2f 00000000 0000000000'],
    ['webp', '52494646 16000000 57454250 56503820 0a000000 300100 9d012a 0100 0100'],
  ]) {
    const bytes = Buffer.from(hex.replaceAll(' ', ''), 'hex')
    const url = 'data:image/' + kind + ';base64,' + bytes.toString('base64')
    assert.deepEqual(checkImage(url), { bytes, mime: 'image/' + kind })
  }
  const wide = Buffer.from(png)
  wide.writeUInt32BE(16385, 16)
  assert.throws(() => checkImage('data:image/png;base64,' + wide.toString('base64')), /尺寸/)
  assert.throws(() => checkImage('data:image/svg+xml;base64,PHN2Zy8+'), /格式/)
})

test('saving keeps original bytes, sanitizes names and respects cancellation', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chamber-image-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  const destination = path.join(dir, 'chosen.png')
  fs.writeFileSync(destination, 'previous')
  const result = await saveImage('C:\\temp\\con.png', data, (name) => {
    assert.equal(name, 'image.png')
    return null
  })
  assert.deepEqual(result, { canceled: true })
  const never = () => assert.fail('unexpected dialog')
  for (const invalid of ['https://example.org/a.png', data + '!', data.replace('png', 'gif')])
    await assert.rejects(saveImage('a.png', invalid, never), /格式/)
  assert.equal(fs.readFileSync(destination, 'utf8'), 'previous')
  const saved = await saveImage('/tmp/结果?😀.exe', data, (name) => {
    assert.equal(name, '结果_😀.png')
    return destination
  })
  assert.deepEqual(saved, { saved: true })
  assert.deepEqual(fs.readFileSync(destination), png)
  assert.deepEqual(fs.readdirSync(dir), ['chosen.png'])
})

test('closing a gateway aborts active image reads and prevents further reads', async (t) => {
  const server = http.createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const gateway = createGateway({
    origin: 'http://127.0.0.1:' + server.address().port,
    headers: { authorization: 'Basic fixture' },
  })
  t.after(() => {
    gateway.close()
    server.close()
    server.closeAllConnections()
  })
  const request = once(server, 'request')
  const read = gateway.previewImage('/work', '/tmp/chart.png')
  const [req, res] = await request
  assert.equal(req.headers.authorization, 'Basic fixture')
  res.writeHead(200, { 'Content-Type': 'image/png' })
  res.write(png.subarray(0, 100))
  gateway.close()
  await assert.rejects(read)
  await assert.rejects(gateway.previewImage('/work', 'another.png'), /连接已断开/)
})
