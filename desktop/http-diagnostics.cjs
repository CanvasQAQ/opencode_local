'use strict'

function responseType(response) {
  const value = response.headers?.['content-type']
  return typeof value === 'string' ? value.split(';', 1)[0].trim().toLowerCase() : ''
}

// Observe only small, complete, uncompressed error bodies. The caller still
// owns the response and may pipe it immediately. Pass data only to diagnosis().
function observeError(response, problem) {
  const limit = 8192
  const { statusCode, headers = {} } = response
  const type = responseType(response)
  if (
    !(type === 'text/plain' || type === 'application/json' || type.endsWith('+json')) ||
    headers['content-encoding'] ||
    Number(headers['content-length']) > limit
  )
    return problem(statusCode)

  let bytes = Buffer.alloc(limit),
    size = 0
  function collect(chunk) {
    if (!Buffer.isBuffer(chunk) || size + chunk.length > limit) return finish()
    size += chunk.copy(bytes, size)
  }
  function finish(complete = false) {
    if (!bytes) return
    response.off('data', collect)
    clearTimeout(timer)
    let data
    if (complete && response.complete !== false) {
      const text = bytes.toString('utf8', 0, size)
      try {
        data = JSON.parse(text)
      } catch {
        if (type === 'text/plain') data = text
      }
    }
    bytes = null
    problem(statusCode, data)
  }
  const timer = setTimeout(finish, 1000).unref()
  response.on('data', collect)
  response.once('end', () => finish(true))
  response.once('error', () => finish())
  response.once('close', () => finish())
}

module.exports = { observeError, responseType }
