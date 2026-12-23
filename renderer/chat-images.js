// Limit work to this conversation. A new reply can overwrite a previously
// generated file, so two turns with the same path must not share cached bytes.
export function imageReader(directory, online, route) {
  const cache = new Map()
  const pending = new Map()
  const queue = []
  let size = 0
  let active = 0
  let closed = false

  async function read(file) {
    if (file.url) {
      if (file.url.length > 4 * Math.ceil((16 * 1024 * 1024) / 3) + 32)
        throw Error('图片超过 16 MB')
      const { error } = await window.desktop.checkImage(file.url)
      if (error) throw Error(error)
      return file.url
    }
    if (!online) throw Error('连接已断开')
    const { url, error } = await window.desktop.previewImage(directory, file.path, route)
    if (error || !url) throw Error(error || '无法读取图片')
    return url
  }
  function pump() {
    while (active < 3 && queue.length) {
      const { key, file, resolve, reject } = queue.shift()
      if (closed) {
        reject(Error('会话已切换'))
        continue
      }
      active++
      read(file)
        .then((url) => {
          if (!closed) {
            cache.set(key, url)
            size += url.length
            while (size > 32 * 1024 * 1024 || cache.size > 24) {
              const oldest = cache.keys().next().value
              size -= cache.get(oldest).length
              cache.delete(oldest)
            }
          }
          resolve(url)
        }, reject)
        .finally(() => {
          pending.delete(key)
          active--
          pump()
        })
    }
  }
  return {
    async load(file, turn, retry = false) {
      if (closed) throw Error('会话已切换')
      const key = file.url || turn + '\0' + file.absolute
      if (retry && cache.has(key)) {
        size -= cache.get(key).length
        cache.delete(key)
      }
      if (cache.has(key)) return cache.get(key)
      if (!pending.has(key)) {
        const job = new Promise((resolve, reject) => queue.push({ key, file, resolve, reject }))
        pending.set(key, job)
        pump()
      }
      return pending.get(key)
    },
    close() {
      closed = true
      cache.clear()
      pump()
    },
  }
}

export async function copyImage(url) {
  const source = new Image()
  source.src = url
  await source.decode()
  const canvas = document.createElement('canvas')
  canvas.width = source.naturalWidth
  canvas.height = source.naturalHeight
  canvas.getContext('2d').drawImage(source, 0, 0)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw Error('无法复制图片')
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}
