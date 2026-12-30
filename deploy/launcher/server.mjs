import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

const root = join(import.meta.dirname, '../..')
const page = readFileSync(join(import.meta.dirname, 'setup.html'), 'utf8').replace(
  '{{mark}}',
  readFileSync(join(root, 'public/mark.svg'), 'utf8'),
)
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const id = /^[a-f0-9]{32}$/i

function plan(data) {
  const fields = new URLSearchParams(data)
  const { provider, workspace, region, host, account, zone } = Object.fromEntries(fields)
  if (
    provider === 'railway' &&
    fields.size === 3 &&
    workspace &&
    /^[\w][\w-]{0,99}$/.test(workspace) &&
    ['iad', 'sjc', 'ams', 'sin'].includes(region)
  ) {
    return [process.execPath, ['deploy/railway/launch.mjs', '--launch', workspace, region], {}]
  }
  if (!host || host.length > 253 || !domain.test(host)) return
  if (provider === 'cloudflare' && fields.size === 4 && id.test(account) && id.test(zone)) {
    return [
      process.execPath,
      ['deploy/cloudflare/launch.mjs', '--launch', host, account, zone],
      { token: true },
    ]
  }
  if (provider === 'docker' && fields.size === 2) {
    return [
      'docker',
      ['compose', '-f', 'compose.yaml', '-f', 'deploy/vps/https.yaml', 'up', '--build', '-d', '--wait'],
      { env: { ...process.env, BRAIN_DOMAIN: host } },
    ]
  }
}

function privateToken(home) {
  const fd = openSync(
    join(home, 'cloudflare-api-token'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  const stat = fstatSync(fd)
  if (
    stat.isFile() &&
    stat.uid === process.getuid() &&
    !(stat.mode & 0o077) &&
    stat.size > 0 &&
    stat.size <= 4096
  )
    return fd
  closeSync(fd)
  throw Error('Invalid token file')
}

// A browser can submit a cross-site form to loopback. Require the exact origin
// and a fresh unguessable URL, then retire the listener before starting a job.
export async function listen({ run = spawn, home = homedir(), ttl = 600_000 } = {}) {
  const path = '/' + randomBytes(32).toString('base64url')
  let active = true
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, async (req, res) => {
    const nonce = randomBytes(16).toString('hex')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'nonce-" +
        nonce +
        "'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    )
    res.setHeader('Connection', 'close')
    const reply = (status, text) => {
      res.statusCode = status
      res.end(page.replace('{{nonce}}', nonce).replace('{{content}}', text))
    }
    const headers = req.headersDistinct
    if (
      !active ||
      req.url !== path ||
      headers.host?.length !== 1 ||
      req.headers.host !== host ||
      (headers.origin && (headers.origin.length !== 1 || req.headers.origin !== origin))
    ) {
      res.writeHead(403).end()
      return
    }
    if (req.method === 'GET') return reply(200, forms)
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      headers['content-type']?.length !== 1 ||
      !/^application\/x-www-form-urlencoded(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'])
    ) {
      res.writeHead(403).end()
      return
    }
    let body = ''
    try {
      for await (const chunk of req) {
        if (body.length + chunk.length > 1024) return res.writeHead(413).end()
        body += chunk.toString('latin1')
      }
    } catch {
      return res.destroy()
    }
    if (!active || res.destroyed) return res.writeHead(410).end()
    const job = plan(body)
    if (!job)
      return reply(
        400,
        '<h1>Check your details</h1><p>Use the requested IDs and a plain lowercase hostname without a path or protocol.</p><a href="">Return to setup</a>',
      )
    const [command, args, options] = job
    let fd
    if (options.token) {
      try {
        fd = privateToken(home)
      } catch {
        return reply(
          400,
          '<h1>Check the token file</h1><p>Save your temporary token in <code>~/cloudflare-api-token</code> as a private file you own (mode 0600).</p><a href="">Return to setup</a>',
        )
      }
    }
    close()
    try {
      const child = run(command, args, {
        cwd: root,
        env: options.env,
        stdio: [fd ?? 'ignore', 'inherit', 'inherit'],
      })
      child.on('error', () => {
        process.exitCode = 1
        console.error('Could not start the launcher. Check the local prerequisites.')
      })
      child.on('exit', (code) => {
        process.exitCode = code ?? 1
      })
      reply(
        202,
        '<h1>Launch requested</h1><p>Follow progress in the terminal where you ran <code>bun run self-host</code>. Check the deployment there before opening your site.</p><p>This setup link is now closed.</p>',
      )
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port
  const origin = 'http://' + host
  const timer = setTimeout(() => {
    close()
    server.closeAllConnections()
  }, ttl)
  function close() {
    active = false
    clearTimeout(timer)
    server.close()
  }
  return { url: origin + path, close }
}

const forms = readFileSync(join(import.meta.dirname, 'forms.html'), 'utf8')
if (process.argv[1] === import.meta.filename) {
  const { url } = await listen()
  console.log(
    'Open this private link on this computer within 10 minutes. It accepts one local launch.\n' + url,
  )
}
