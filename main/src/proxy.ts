import type { Server } from 'http'
import { app, net, session } from 'electron'
import type { Logger } from './RemoteLogger'
import { AI_HOSTS, readApiKey } from './host-files/ai-keys'

const PROXY_HOSTS = [
  { host: 'www.pathofexile.com', official: true },
  { host: 'ru.pathofexile.com', official: true },
  { host: 'pathofexile.tw', official: true },
  { host: 'poe.kakaogames.com', official: true },
  { host: 'poe.ninja', official: false },
  { host: 'www.poeprices.info', official: false },
]

// AI provider hosts: the API key is added here (see host-files/ai-keys.ts).
for (const host in AI_HOSTS) {
  PROXY_HOSTS.push({ host, official: false })
}
const AUTH_HEADERS = ['authorization', ...Object.values(AI_HOSTS).map(h => h.authHeader)]

function isLoopback (address: string | undefined) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

export class HttpProxy {
  constructor (
    server: Server,
    logger: Logger
  ) {
    server.addListener('request', (req, res) => {
      if (!req.url?.startsWith('/proxy/')) return
      const host = req.url.split('/', 3)[2]

      const official = PROXY_HOSTS.find(entry => entry.host === host)?.official
      if (official === undefined) return req.destroy()

      for (const key in req.headers) {
        if (key.startsWith('sec-') || key === 'host' || key === 'origin' || key === 'content-length') {
          delete req.headers[key]
        }
      }

      const aiHost = AI_HOSTS[host]
      if (aiHost) {
        for (const name of AUTH_HEADERS) delete req.headers[name]
        const apiKey = readApiKey(aiHost.keyEnvVar)
        // Only the local overlay may use the key, even when started with --listen.
        if (!isLoopback(req.socket.remoteAddress) || !apiKey) {
          res.writeHead(401, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            type: 'error',
            error: {
              type: 'authentication_error',
              message: apiKey
                ? 'AI requests are only allowed from this computer.'
                : `No ${aiHost.keyEnvVar} found. Add it to apt-data/ai-keys.json (Settings → Price check → Open data folder).`
            }
          }))
          return
        }
        req.headers[aiHost.authHeader] = apiKey
      }

      const proxyReq = net.request({
        url: 'https://' + req.url.slice('/proxy/'.length),
        method: req.method,
        headers: {
          ...req.headers,
          'user-agent': app.userAgentFallback
        },
        useSessionCookies: true,
        referrerPolicy: 'no-referrer-when-downgrade'
      })
      proxyReq.addListener('response', (proxyRes) => {
        const resHeaders = { ...proxyRes.headers }
        // `net.request` returns an already decoded body
        if (resHeaders['content-encoding']) {
          delete resHeaders['content-encoding']
          // the upstream length is of the compressed body; let Node use chunked encoding
          delete resHeaders['content-length']
        }
        res.writeHead(proxyRes.statusCode, proxyRes.statusMessage, resHeaders)
        ;(proxyRes as unknown as NodeJS.ReadableStream).pipe(res)
      })
      proxyReq.addListener('error', (err) => {
        if (res.destroyed) return // aborted below, the client already left
        logger.write(`error [cors-proxy] ${err.message} (${host})`)
        res.destroy(err)
      })
      // The client gave up (cancel or time limit): stop the upstream request too.
      res.once('close', () => {
        if (!res.writableFinished) proxyReq.abort()
      })
      req.pipe(proxyReq as unknown as NodeJS.WritableStream)
    })

    session.defaultSession.webRequest.onHeadersReceived((details, next) => {
      // Cloudflare sets cookies with Partitioned attribute, however `net.request` API
      // doesn't provide a way to specify partition key, so we simply remove it.
      const cookies = details.responseHeaders?.['set-cookie']
      if (cookies) {
        details.responseHeaders!['set-cookie'] = cookies.map(cookie => {
          return cookie.split(';')
            .filter(part => part.trim().toLowerCase() !== 'partitioned')
            .join(';')
        })
      }
      next({ responseHeaders: details.responseHeaders })
    })
  }
}
