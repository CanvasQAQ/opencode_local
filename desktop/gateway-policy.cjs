'use strict'

class InvalidRequest extends Error {
  constructor(status = 400) {
    super('Invalid request')
    this.status = status
  }
}

// Only origin-form requests are valid on the fixed SSH tunnel. Server owns
// route discovery, parameter validation and access decisions.
function parseRoute(req, websocket = false) {
  const [raw, search = ''] = req.url.split(/\?(.*)/s)
  const path = raw.slice(4)
  if (!raw.startsWith('/api/') || path.startsWith('//') || /[\\#\s]/.test(raw))
    throw new InvalidRequest(403)
  if (websocket && !/^\/(?:api\/)?pty\/[^/]+\/connect$/.test(path)) throw new InvalidRequest(403)
  const query = new URLSearchParams(search)
  if (req.headers['x-opencode-directory'] && !query.has('directory')) {
    try {
      query.set('directory', decodeURIComponent(req.headers['x-opencode-directory']))
    } catch {
      throw new InvalidRequest()
    }
  }
  return { path, remote: path + (query.size ? '?' + query : '') }
}

module.exports = { InvalidRequest, parseRoute }
