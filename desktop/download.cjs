'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')
const { json } = require('node:stream/consumers')

function suggestedName(file) {
  // Neither remote paths nor Content-Disposition may choose a local destination.
  const name = path.posix
    .basename(file)
    .replace(/[\x00-\x1f\x7f<>:"\\|?*\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/[ .]+$/, '')
  return !name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name) ? 'download' : name
}

function check(response) {
  if (response.statusCode === 200 && !response.headers['content-range']) return
  response.destroy()
  if ([401, 403].includes(response.statusCode)) throw Error('服务端拒绝读取该文件')
  if (response.statusCode === 404) throw Error('文件不存在或服务端不支持下载')
  throw Error('服务端未返回完整文件')
}

async function openFile(get, directory, file, image = false) {
  const url =
    '/api/fs/read/' +
    file.split('/').map(encodeURIComponent).join('/') +
    '?' +
    new URLSearchParams({ 'location[directory]': directory })
  const raw = await get(url)
  if (![404, 405, 501].includes(raw.statusCode)) {
    check(raw)
    // Older servers can return their web app instead of a missing API route.
    const type = raw.headers['content-type']?.split(';')[0].trim().toLowerCase()
    const html = type === 'text/html'
    const fileHeaders = raw.headers.etag && raw.headers['last-modified']
    if (
      type === 'application/octet-stream' ||
      (image && type?.startsWith('image/')) ||
      (fileHeaders && (!html || /\.html?$/i.test(file)))
    )
      return { response: raw, legacy: false }
  }
  raw.destroy()
  const response = await get('/file/content?' + new URLSearchParams({ directory, path: file }))
  check(response)
  if (response.headers['content-type']?.split(';')[0] !== 'application/json') {
    response.destroy()
    throw Error('服务端不支持下载')
  }
  return { response, legacy: true }
}

// Count the response body before decoding. On legacy servers Content-Length
// describes the JSON transfer, which can be larger than the saved file.
async function* measure(response, progress) {
  const size = Number(response.headers['content-length'])
  const total = Number.isSafeInteger(size) && size > 0 ? size : null
  let received = 0
  let reported = 0
  let next = 0
  if (total) progress({ received, total })
  for await (const chunk of response) {
    received += chunk.length
    const now = Date.now()
    if (now >= next) {
      progress({ received, total })
      reported = received
      next = now + 150
    }
    yield chunk
  }
  if (reported !== received) progress({ received, total })
}

async function source(get, directory, file, progress) {
  const { response, legacy } = await openFile(get, directory, file)
  const stream = progress ? measure(response, progress) : response
  if (!legacy) return stream
  const data = await json(stream)
  const content = data?.content
  if (typeof content === 'string' && content.length) {
    if (data.encoding === 'base64') {
      const bytes = Buffer.from(content, 'base64')
      if (bytes.toString('base64') === content) return [bytes]
    } else if (data.type === 'text' && !data.encoding) return [Buffer.from(content)]
  }
  throw Error('旧版服务端未返回完整内容，无法下载此文件')
}

async function saveFile(name, choose, open) {
  const destination = await choose(name)
  if (!destination) return { canceled: true }
  // Never truncate an existing file on a failed request or interrupted transfer.
  const temporary = await fs.promises.mkdtemp(path.join(path.dirname(destination), '.chamber-'))
  const part = path.join(temporary, 'file')
  try {
    const stream = await open()
    await pipeline(stream, fs.createWriteStream(part, { flags: 'wx', mode: 0o600 }))
    await fs.promises.rename(part, destination)
    return { saved: true }
  } finally {
    await fs.promises.rm(temporary, { recursive: true, force: true }).catch(() => {})
  }
}

async function download(get, directory, file, choose, progress) {
  if (
    typeof file !== 'string' ||
    /[\x00-\x1f\x7f]/.test(file) ||
    file.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw Error('仅支持下载项目内的文件')
  return saveFile(suggestedName(file), choose, () => source(get, directory, file, progress))
}
module.exports = { download, openFile, saveFile, suggestedName }
