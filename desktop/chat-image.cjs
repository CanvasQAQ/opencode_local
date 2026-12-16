'use strict'

const path = require('node:path').posix
const { openFile, saveFile, suggestedName } = require('./download.cjs')

const limit = 16 * 1024 * 1024
const encodedLimit = Math.ceil(limit / 3) * 4
const invalid = () => Error('无法读取图片，请检查文件及格式')
const oversized = () => Error('图片超过 16 MB')

function location(directory, file) {
  const valid = (value) =>
    typeof value === 'string' &&
    value.length <= 4096 &&
    !/[\x00-\x1f\x7f\\]/.test(value) &&
    !/^(?:\/\/|[a-z][\w+.-]*:)/i.test(value) &&
    !value.split('/').includes('..')
  if (
    !valid(directory) ||
    !path.isAbsolute(directory) ||
    !valid(file) ||
    !/\.(?:png|jpe?g|gif|webp)$/i.test(file)
  )
    throw Error('图片路径无效')
  const absolute = path.resolve(directory, file)
  const relative = path.relative(directory, absolute)
  // The server resolves files against the requested location, not the desktop.
  if (relative === '..' || relative.startsWith('../'))
    return [path.dirname(absolute), path.basename(absolute)]
  if (!relative) throw Error('图片路径无效')
  return [directory, relative]
}

async function readBounded(response, max) {
  if (Number(response.headers['content-length']) > max) {
    response.destroy()
    throw oversized()
  }
  const chunks = []
  let total = 0
  for await (const chunk of response) {
    total += chunk.length
    if (total > max) throw oversized()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

function decodeBase64(content) {
  if (typeof content !== 'string' || !content.length) throw invalid()
  if (content.length > encodedLimit) throw oversized()
  const bytes = Buffer.from(content, 'base64')
  if (bytes.length > limit) throw oversized()
  if (bytes.toString('base64') !== content) throw invalid()
  return bytes
}

// Bound the decoded frame size before passing untrusted bytes to Chromium.
function header(b) {
  if (b.length < 13) throw invalid()
  const tag = (at, size) => b.toString('latin1', at, at + size)
  if (b.length >= 33 && tag(0, 8) === '\x89PNG\r\n\x1a\n' && tag(12, 4) === 'IHDR')
    return ['image/png', b.readUInt32BE(16), b.readUInt32BE(20)]
  if (['GIF87a', 'GIF89a'].includes(tag(0, 6)))
    return ['image/gif', b.readUInt16LE(6), b.readUInt16LE(8)]
  if (b.length >= 30 && tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') {
    if (tag(12, 4) === 'VP8X')
      return ['image/webp', b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1]
    if (tag(12, 4) === 'VP8L' && b[20] === 0x2f) {
      const size = b.readUInt32LE(21)
      return ['image/webp', (size & 0x3fff) + 1, ((size >>> 14) & 0x3fff) + 1]
    }
    if (tag(12, 4) === 'VP8 ' && tag(23, 3) === '\x9d\x01\x2a')
      return ['image/webp', b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff]
  }
  if (b.readUInt16BE(0) === 0xffd8) {
    // JPEG frame markers can follow variable-length EXIF and color profiles.
    let i = 2
    while (i + 8 < b.length && b[i++] === 0xff) {
      if (b[i] === 0xff) continue
      const marker = b[i++]
      const size = b.readUInt16BE(i)
      if (size < 2 || i + size > b.length || marker === 0xda) break
      if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8)
        return ['image/jpeg', b.readUInt16BE(i + 5), b.readUInt16BE(i + 3)]
      i += size
    }
  }
  throw invalid()
}

function validate(bytes, claimed) {
  const [mime, width, height] = header(bytes)
  if (claimed && claimed !== 'application/octet-stream' && claimed !== mime) throw invalid()
  if (!width || !height) throw invalid()
  if (width * height > 40000000 || Math.max(width, height) > 16384)
    throw Error('图片尺寸过大，无法预览')
  return mime
}

async function previewImage(get, directory, file) {
  const [root, name] = location(directory, file)
  const { response, legacy } = await openFile(get, root, name, true)
  const data = await readBounded(response, legacy ? encodedLimit + 65536 : limit)
  let bytes = data
  let type = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
  if (legacy) {
    const image = JSON.parse(data.toString('utf8'))
    if (image?.encoding !== 'base64') throw invalid()
    bytes = decodeBase64(image.content)
    type = image.mimeType
  }
  const mime = validate(bytes, type)
  return { url: 'data:' + mime + ';base64,' + bytes.toString('base64') }
}

function checkImage(url) {
  if (typeof url !== 'string') throw invalid()
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,/i.exec(url)
  if (!match) throw invalid()
  const bytes = decodeBase64(url.slice(match[0].length))
  const mime = validate(bytes, match[1].toLowerCase())
  return { bytes, mime }
}

async function saveImage(filename, url, choose) {
  if (typeof filename !== 'string' || filename.length > 4096) throw invalid()
  const { bytes, mime } = checkImage(url)
  const stem = path.parse(filename.replaceAll('\\', '/')).name.replace(/^\.+/, '') || 'image'
  const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice(6)
  const name = suggestedName(Array.from(stem).slice(0, 60).join('') + '.' + extension)
  return saveFile(name === 'download' ? 'image.' + extension : name, choose, () => [bytes])
}

module.exports = { previewImage, checkImage, saveImage }
