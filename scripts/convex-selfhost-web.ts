// The Docker web process shares the Vercel adapter. The Convex admin key
// stays out of this process, its image and the browser.
import { serve, type HttpBindings } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Handler } from 'hono'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { policyPath } from '../src/policyPaths.js'
import { cloudApp } from '../src/cloud/api.js'
import { digest } from '../src/cloud/auth.js'

const env = process.env
const origin = new URL(env.PUBLIC_ORIGIN!)
const local = origin.protocol === 'http:' && origin.hostname === '127.0.0.1'
const inbox = env.BRAIN_LOCAL_INBOX === '1'
if (env.BRAIN_CONVEX_SELF_HOSTED !== '1' || origin.origin !== env.PUBLIC_ORIGIN)
  throw Error('Set a canonical LOCAL_ORIGIN without a path.')
if (!local && origin.protocol !== 'https:') throw Error('Remote origins require HTTPS.')
if (inbox && !local) throw Error('The test inbox is only available on loopback.')
if (!inbox && (!env.RESEND_API_KEY || !env.BRAIN_FROM)) throw Error('Configure code delivery before startup.')

// A local-only mail sink for single-machine testing. No HTTP routes expose
// codes. The web container stores them in tmpfs, outside the static tree.
const file = (email: string) => '/tmp/otp-' + digest(email)
async function capture(email: string, code: string) {
  writeFileSync(file(email), JSON.stringify({ code, expiry: Date.now() + 600000 }), { mode: 0o600 })
}
if (process.argv[2] === 'code') {
  if (!inbox) throw Error('Local inbox disabled.')
  const path = file(process.argv[3])
  try {
    const { code, expiry } = JSON.parse(readFileSync(path, 'utf8'))
    unlinkSync(path)
    if (Date.now() >= expiry) throw Error()
    console.log(code)
  } catch {
    console.error('No recent code for this address. Request one in the browser.')
    process.exitCode = 1
  }
} else {
  const api = cloudApp(inbox ? capture : undefined)
  const app = new Hono<{ Bindings: HttpBindings }>()
  app.get('/health', (c) => c.text('ok'))
  app.use('*', async (c, next) => {
    if (c.req.header('host') !== origin.host) return c.text('Invalid host.', 403)
    c.header('Referrer-Policy', 'no-referrer')
    c.header('X-Frame-Options', 'DENY')
    c.header('X-Content-Type-Options', 'nosniff')
    await next()
  })
  const route: Handler<{ Bindings: HttpBindings }> = (c) => {
    const url = new URL(c.req.url)
    // TLS terminates at the operator's reverse proxy. Use only the configured
    // scheme and the verified Host, never client-supplied forwarding headers.
    url.protocol = origin.protocol
    url.host = origin.host
    const request = new Request(url, c.req.raw)
    request.headers.set('x-real-ip', c.env.incoming.socket.remoteAddress ?? 'unknown')
    return api.fetch(request)
  }
  app.all('/mcp', route)
  app.all('/api/*', route)
  app.use(
    '*',
    serveStatic({
      root: './dist',
      rewriteRequestPath: policyPath,
      onFound(path, c) {
        if (path.endsWith('.html')) c.header('Cache-Control', 'no-cache')
      },
    }),
  )
  serve({ fetch: app.fetch, port: 3000, hostname: '0.0.0.0' })
}
