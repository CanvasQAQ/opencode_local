'use strict'

// The worker is the sole owner of the on-disk connection. Only displayable
// text lives here. The cache is never consulted for prompts or permission state.
const { parentPort, workerData } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const { cliEngine } = require('./engines.cjs')
let db
let limit
const id = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value)
const validTime = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0)
function database() {
  if (db) return db
  const connection = new DatabaseSync(workerData.file)
  try {
    connection.exec(
      'PRAGMA busy_timeout=120; PRAGMA auto_vacuum=FULL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=256; PRAGMA journal_size_limit=2097152; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;',
    )
    connection.exec(
      'CREATE TABLE IF NOT EXISTS sessions (' +
        ' host TEXT NOT NULL, dir TEXT NOT NULL, sid TEXT NOT NULL, title TEXT NOT NULL,' +
        ' updated INTEGER NOT NULL, touched INTEGER NOT NULL, PRIMARY KEY(host,dir,sid));' +
        'CREATE TABLE IF NOT EXISTS messages (' +
        ' host TEXT, dir TEXT, sid TEXT, mid TEXT, created INTEGER NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL,' +
        ' PRIMARY KEY(host,dir,sid,mid), FOREIGN KEY(host,dir,sid) REFERENCES sessions(host,dir,sid) ON DELETE CASCADE);' +
        'CREATE INDEX IF NOT EXISTS history ON messages(host,dir,sid,created,mid);' +
        'CREATE INDEX IF NOT EXISTS recent ON sessions(touched);' +
        'CREATE TABLE IF NOT EXISTS catalog (' +
        ' host TEXT, dir TEXT, sid TEXT, title TEXT NOT NULL, updated INTEGER NOT NULL, parent TEXT, PRIMARY KEY(host,dir,sid));' +
        'CREATE TABLE IF NOT EXISTS drafts (' +
        ' host TEXT, dir TEXT, sid TEXT, body TEXT NOT NULL, PRIMARY KEY(host,dir,sid));',
    )
    db = connection
    return db
  } catch (e) {
    connection.close()
    throw e
  }
}
function write(fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    fn()
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
function size() {
  return (
    db.prepare('PRAGMA page_count').get().page_count *
    db.prepare('PRAGMA page_size').get().page_size
  )
}
function trim() {
  if (size() <= limit) return
  // Evict complete sessions, never leave a misleading hole in a transcript.
  const evict = db.prepare(
    'DELETE FROM sessions WHERE rowid IN (SELECT rowid FROM sessions ORDER BY touched LIMIT 1)',
  )
  while (size() > limit * 0.92 && evict.run().changes) {}
}
function execute(data) {
  const { action, id: host, directory: dir, sessionID: sid } = data
  if (action === 'close') {
    db?.close()
    db = null
    return
  }
  database()
  limit = data.limit * 1024 * 1024
  if (action === 'stats') {
    trim()
    return {
      bytes: size(),
      count: db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count,
    }
  }
  if (action === 'prune') {
    const keep = new Map(data.projects.map(([key, dirs]) => [key, new Set(dirs)]))
    write(() => {
      for (const table of ['sessions', 'catalog', 'drafts']) {
        const remove = db.prepare('DELETE FROM ' + table + ' WHERE host=? AND dir=?')
        for (const row of db.prepare('SELECT DISTINCT host,dir FROM ' + table).all())
          if (!keep.get(row.host)?.has(row.dir)) remove.run(row.host, row.dir)
      }
    })
    return
  }
  if (action === 'search') {
    const term = String(data.term || '')
      .trim()
      .slice(0, 160)
      .toLowerCase()
    const filter = term
      ? ' WHERE instr(lower(title),?) OR EXISTS (SELECT 1 FROM messages m WHERE m.host=s.host AND m.dir=s.dir AND m.sid=s.sid AND instr(lower(m.body),?))'
      : ''
    return db
      .prepare(
        'SELECT host AS id,dir AS directory,sid AS sessionID,title,updated FROM sessions s' +
          filter +
          ' ORDER BY touched DESC LIMIT 100',
      )
      .all(...(term ? [term, term] : []))
  }
  if (action === 'list') {
    // Older caches contain only the transcripts that were opened on this device.
    return db
      .prepare(
        'SELECT sid AS id,title,updated,parent AS parentID FROM catalog WHERE host=? AND dir=? ' +
          'UNION ALL SELECT sid,title,updated,NULL FROM sessions s WHERE host=? AND dir=? ' +
          'AND NOT EXISTS (SELECT 1 FROM catalog c WHERE c.host=s.host AND c.dir=s.dir AND c.sid=s.sid) ORDER BY updated DESC',
      )
      .all(host, dir, host, dir)
  }
  if (action === 'drafts') {
    return db
      .prepare('SELECT sid AS id,body AS text FROM drafts WHERE host=? AND dir=?')
      .all(host, dir)
  }
  if (action === 'draft') {
    if ((sid !== '' && !id(sid)) || typeof data.text !== 'string' || data.text.length > 1048576)
      throw Error()
    if (data.text)
      db.prepare(
        'INSERT INTO drafts VALUES (?,?,?,?) ON CONFLICT(host,dir,sid) DO UPDATE SET body=excluded.body',
      ).run(host, dir, sid, data.text)
    else db.prepare('DELETE FROM drafts WHERE host=? AND dir=? AND sid=?').run(host, dir, sid)
    return { saved: true }
  }
  if (action === 'retain') {
    // OpenCode's /session snapshot has no authority over CLI conversations.
    const keep = new Map(
      data.sessions.filter((s) => id(s.id) && !cliEngine(s.id)).map((s) => [s.id, s]),
    )
    const remove = db.prepare('DELETE FROM sessions WHERE host=? AND dir=? AND sid=?')
    const rename = db.prepare(
      'UPDATE sessions SET title=?, updated=? WHERE host=? AND dir=? AND sid=?',
    )
    const discard = db.prepare('DELETE FROM catalog WHERE host=? AND dir=? AND sid=?')
    const index = db.prepare(
      'INSERT INTO catalog VALUES (?,?,?,?,?,?) ON CONFLICT(host,dir,sid) DO UPDATE SET title=excluded.title,updated=excluded.updated,parent=excluded.parent',
    )
    write(() => {
      const old = new Map(
        db
          .prepare('SELECT sid,title,updated,parent FROM catalog WHERE host=? AND dir=?')
          .all(host, dir)
          .map((row) => [row.sid, row]),
      )
      for (const key of old.keys()) if (!keep.has(key)) discard.run(host, dir, key)
      for (const s of keep.values()) {
        const previous = old.get(s.id)
        const title = String(s.title || '').slice(0, 512)
        const updated = validTime(s.updated)
        const parent = id(s.parentID) ? s.parentID : null
        if (
          !previous ||
          previous.title !== title ||
          previous.updated !== updated ||
          previous.parent !== parent
        )
          index.run(host, dir, s.id, title, updated, parent)
      }
      for (const row of db
        .prepare('SELECT sid,title,updated FROM sessions WHERE host=? AND dir=?')
        .all(host, dir)) {
        if (cliEngine(row.sid)) continue
        const s = keep.get(row.sid)
        if (!s || s.reverted) remove.run(host, dir, row.sid)
        else if (s.title !== row.title || s.updated !== row.updated)
          rename.run(String(s.title || '').slice(0, 512), validTime(s.updated), host, dir, row.sid)
      }
    })
    return
  }
  if (!id(sid)) throw Error()
  const key = [host, dir, sid]
  if (action === 'read') {
    const args = data.before
      ? [...key, validTime(data.before.created), String(data.before.id)]
      : key
    const before = data.before ? ' AND (created,mid)<(?,?)' : ''
    const rows = db
      .prepare(
        'SELECT mid AS id,role,body AS text,created FROM messages WHERE host=? AND dir=? AND sid=?' +
          before +
          ' ORDER BY created DESC,mid DESC LIMIT 76',
      )
      .all(...args)
    return { more: rows.length > 75, rows: rows.slice(0, 75).reverse() }
  }
  if (action === 'forget') {
    db.prepare('DELETE FROM sessions WHERE host=? AND dir=? AND sid=?').run(...key)
    return
  }
  if (action !== 'save' || !Array.isArray(data.rows) || data.rows.length > 256) throw Error()
  const put = db.prepare(
    'INSERT INTO messages VALUES (?,?,?,?,?,?,?) ON CONFLICT(host,dir,sid,mid) DO UPDATE SET body=excluded.body,created=excluded.created,role=excluded.role',
  )
  const remove = db.prepare('DELETE FROM messages WHERE host=? AND dir=? AND sid=? AND mid=?')
  write(() => {
    db.prepare(
      'INSERT INTO sessions VALUES (?,?,?,?,?,?) ON CONFLICT(host,dir,sid) DO UPDATE SET title=excluded.title,updated=excluded.updated,touched=excluded.touched',
    ).run(...key, String(data.title || '').slice(0, 512), validTime(data.updated), Date.now())
    if (data.reset) db.prepare('DELETE FROM messages WHERE host=? AND dir=? AND sid=?').run(...key)
    for (const row of data.rows) {
      if (!id(row.id)) throw Error()
      if (!row.text || !['assistant', 'user'].includes(row.role)) remove.run(...key, row.id)
      else
        put.run(...key, row.id, validTime(row.created), row.role, String(row.text).slice(0, 16384))
    }
    db.prepare(
      'DELETE FROM messages WHERE rowid IN (SELECT rowid FROM messages WHERE host=? AND dir=? AND sid=? ORDER BY created DESC,mid DESC LIMIT -1 OFFSET 1000)',
    ).run(...key)
    db.prepare(
      'DELETE FROM sessions WHERE host=? AND dir=? AND sid=? AND NOT EXISTS (SELECT 1 FROM messages WHERE host=? AND dir=? AND sid=?)',
    ).run(...key, ...key)
  })
  trim()
}

parentPort.on('message', ({ key, data }) => {
  try {
    parentPort.postMessage({ key, result: execute(data) })
  } catch {
    parentPort.postMessage({ key, failed: true })
  }
})
