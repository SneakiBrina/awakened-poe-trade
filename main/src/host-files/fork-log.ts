import path from 'path'
import fs from 'fs'
import { shell } from 'electron'
import type { Server } from 'http'
import { aiDataDir, ensureKeysFile } from './ai-keys'

// Local logs added by this fork, all written to apt-data:
//   POST /fork-log/ai            -> ai-filter-picks.jsonl (append, one JSON object per line)
//   POST /fork-log/searches      -> searches.jsonl (every price-check search, same format)
//   POST /fork-log/unrecognized  -> unrecognized.json (deduplicated list of unknown items/mods)
//   GET  /fork-log/open          -> opens the apt-data folder
const MAX_JSONL_BYTES = 20_000_000
const MAX_UNRECOGNIZED_ENTRIES = 5_000

function isLoopback (address: string | undefined) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

export function addForkLogRoutes (server: Server) {
  server.addListener('request', (req, res) => {
    if (!req.url?.startsWith('/fork-log/')) return
    if (!isLoopback(req.socket.remoteAddress)) {
      res.writeHead(403)
      res.end()
      return
    }

    if (req.method === 'GET' && req.url === '/fork-log/open') {
      ensureKeysFile()
      void shell.openPath(aiDataDir())
      res.end()
      return
    }

    const handler = (req.method === 'POST') ? HANDLERS[req.url] : undefined
    if (!handler) {
      res.writeHead(404)
      res.end()
      return
    }

    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      body += chunk
      if (body.length > 1_000_000) req.destroy()
    })
    req.once('end', () => {
      try {
        fs.mkdirSync(aiDataDir(), { recursive: true })
        handler(JSON.parse(body) as Record<string, unknown>)
        res.writeHead(204)
      } catch {
        res.writeHead(400)
      }
      res.end()
    })
  })
}

const HANDLERS: Record<string, (record: Record<string, unknown>) => void> = {
  '/fork-log/ai': (record) => appendJsonl('ai-filter-picks.jsonl', record),
  '/fork-log/searches': (record) => appendJsonl('searches.jsonl', record),
  '/fork-log/unrecognized': recordUnrecognized
}

/** Appends one timestamped line; past MAX_JSONL_BYTES the file becomes `*.old.jsonl` (replacing the previous one). */
function appendJsonl (fileName: string, record: Record<string, unknown>) {
  const file = path.join(aiDataDir(), fileName)
  if (fs.existsSync(file) && fs.statSync(file).size > MAX_JSONL_BYTES) {
    fs.renameSync(file, file.replace(/\.jsonl$/, '.old.jsonl'))
  }
  fs.appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), ...record }) + '\n')
}

interface UnrecognizedEntry {
  key: string
  kind: string
  count: number
  firstSeen: string
  lastSeen: string
  [field: string]: unknown
}

/**
 * Keeps one entry per unknown thing (keyed by `record.key`), with a count and
 * the first example, so the file reads as a to-do list for manual data fixes.
 */
function recordUnrecognized (record: Record<string, unknown>) {
  if (typeof record.key !== 'string' || typeof record.kind !== 'string') {
    throw new Error('key and kind are required')
  }
  const file = path.join(aiDataDir(), 'unrecognized.json')
  let entries: UnrecognizedEntry[] = []
  try {
    entries = JSON.parse(fs.readFileSync(file, 'utf8')) as UnrecognizedEntry[]
  } catch {}

  const now = new Date().toISOString()
  const existing = entries.find(e => e.key === record.key)
  if (existing) {
    existing.count += 1
    existing.lastSeen = now
  } else {
    entries.push({ ...record, key: record.key, kind: record.kind, count: 1, firstSeen: now, lastSeen: now })
    if (entries.length > MAX_UNRECOGNIZED_ENTRIES) {
      entries.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
      entries.length = MAX_UNRECOGNIZED_ENTRIES
    }
  }
  // most frequent first: the most useful fixes are at the top
  entries.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
  fs.writeFileSync(file, JSON.stringify(entries, null, 2) + '\n')
}
