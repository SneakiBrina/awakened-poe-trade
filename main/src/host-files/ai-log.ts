import path from 'path'
import fs from 'fs'
import { shell } from 'electron'
import type { Server } from 'http'
import { aiDataDir, ensureKeysFile } from './ai-keys'

// Debug log for AI filter picks (renderer/src/web/price-check/ai).
// One JSON object per line, so it is easy to read back and analyze.
const MAX_BYTES = 20_000_000

function logPath () {
  return path.join(aiDataDir(), 'ai-filter-picks.jsonl')
}

function isLoopback (address: string | undefined) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

export function addAiLogRoutes (server: Server) {
  server.addListener('request', (req, res) => {
    if (!req.url?.startsWith('/ai-log')) return
    if (!isLoopback(req.socket.remoteAddress)) {
      res.writeHead(403)
      res.end()
      return
    }

    if (req.method === 'GET' && req.url === '/ai-log/open') {
      // Opens apt-data, which holds this log and ai-keys.json.
      ensureKeysFile()
      void shell.openPath(aiDataDir())
      res.end()
      return
    }

    if (req.method !== 'POST' || req.url !== '/ai-log') {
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
        const record = JSON.parse(body) as Record<string, unknown>
        const file = logPath()
        fs.mkdirSync(path.dirname(file), { recursive: true })
        if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) {
          fs.renameSync(file, file.replace(/\.jsonl$/, '.old.jsonl'))
        }
        fs.appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), ...record }) + '\n')
        res.writeHead(204)
      } catch {
        res.writeHead(400)
      }
      res.end()
    })
  })
}
