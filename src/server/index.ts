import { admit, reserve } from './agentSafety'
import { allowance } from '../domain/agentSafety'
import { installationStorage, profile, sessionCookie } from './deployment'
import { policyPath } from '../policyPaths'
import { restoreCopy } from './restore'
import { getConnInfo } from '@hono/node-server/conninfo'
import { getAsset, mediaAssignment, serveAsset, singleRange } from './assets'
import { GiB, MiB, maxAssetBytes } from '../domain/storage'
import { Hono, type MiddlewareHandler } from 'hono'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { deleteCookie, getCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { mountAgentPermissions } from './agentPermissions'
import { check, str } from '../domain/types'
import { reviewView } from '../domain/reviews'
import { finishMediaTask, requireMediaTask } from '../domain/mediaRequests'
import { visibleMessages, releaseAgent } from '../domain/work'
import {
  sql,
  authenticate,
  credential,
  scope,
  insert,
  persist,
  createPerson,
  session,
  login,
  digest,
  brandsFor,
  mcpInstallations,
  reviewersFor,
  token,
  init,
  fresh,
  enrollment,
} from './db'
import { readStream, putStream, remove, initStorage } from './storage'
import { agentTools, invoke, context } from './tools'
import { mountMembers } from './members'
import { acceptInvitation, issueSession, reserveSetup, setupBrand } from './enroll'
import { mountIdentity } from './identity'
import { configuredProviders } from './oauth'
import { configuredEmail, mountEmail } from './email'
import { mountMcp } from './mcp'
import { brandBytes, maxArchiveStorage, quotaMessage, storageWarning } from '../domain/storage'
import { receiveAsset, withImport } from './transfers'
import { exportStream, withoutFiles } from './archive'

if (process.env.PUBLIC_ORIGIN) {
  const origin = new URL(process.env.PUBLIC_ORIGIN)
  if (
    !['https:', 'http:'].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw Error('PUBLIC_ORIGIN must be a plain HTTP or HTTPS origin without credentials or a path')
  process.env.PUBLIC_ORIGIN = origin.origin
}
declare module 'hono' {
  interface ContextVariableMap {
    requestId: string
  }
}
const app = new Hono()
app.onError((e: any, c) => {
  const status = Number(e.status) || (e.code === '23505' ? 409 : e instanceof SyntaxError ? 400 : 500)
  if (status === 429) c.header('Retry-After', String(e.retryAfter ?? 60))
  if (status >= 500)
    console.error('Request failed', c.get('requestId'), e.name, e.code ?? '', e.stack?.split('\n')[1])
  return c.json(
    {
      error:
        status >= 500
          ? 'Something went wrong. Check the server logs.'
          : e.code === '23505'
            ? 'Already registered.'
            : e.message,
    },
    status as any,
  )
})
app.use('*', async (c, next) => {
  c.set('requestId', crypto.randomUUID())
  await next()
  c.header('X-Request-ID', c.get('requestId'))
})
app.use('*', async (c, next) => {
  if (c.req.path.startsWith('/api/') || c.req.path === '/mcp') {
    const returning = c.req.method === 'GET' && /^\/api\/auth\/(google|x)\/callback$/.test(c.req.path)
    const origin = c.req.header('origin')
    check(
      returning || !origin || origin === (process.env.PUBLIC_ORIGIN || new URL(c.req.url).origin),
      'Invalid origin',
      403,
    )
    check(returning || c.req.header('sec-fetch-site') !== 'cross-site', 'Cross-site request denied', 403)
  }
  // Commit admission independently so even malformed or denied requests count.
  if (c.req.path === '/mcp' || (c.req.header('authorization') && c.req.path.startsWith('/api/'))) {
    const token = c.req.header('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    await sql.begin((tx) => admit(tx, token ? digest(token) : ''))
  }
  await next()
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Frame-Options', 'DENY')
  c.header(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' blob:; img-src 'self' data: blob:; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  )
  if (c.req.path.startsWith('/api/') || c.req.path === '/mcp') c.header('Cache-Control', 'no-store')
  else if (c.res.headers.get('content-type')?.startsWith('text/html')) c.header('Cache-Control', 'no-cache')
})
const limit = (maxSize: number) =>
  bodyLimit({ maxSize, onError: (c) => c.json({ error: 'Request exceeds the size limit.' }, 413) })
for (const route of [
  '/api/tools/*',
  '/api/invites',
  '/api/setup',
  '/api/login',
  '/api/join',
  '/api/agents',
  '/mcp',
])
  app.use(route, limit(1024 ** 2))
app.get('/health', async (c) => {
  await sql`select 1`
  return c.json({ ok: true })
})
const signInMethods = async () => ({
  setup: await fresh(),
  providers: configuredProviders(),
  email: configuredEmail(),
})
app.get('/api/status', async (c) => c.json(await signInMethods()))
// Only count the address on the direct connection. Untrusted forwarding headers
// cannot mint new buckets. A public proxy should also limit individual visitors.
const windows = new Map<string, { until: number; count: number }>()
setInterval(() => {
  for (const [peer, w] of windows) if (w.until <= Date.now()) windows.delete(peer)
}, 60000).unref()
const limitSignIn: MiddlewareHandler = async (c, next) => {
  const peer = getConnInfo(c).remote.address || 'unknown'
  const prior = windows.get(peer)
  const current = prior && prior.until > Date.now() ? prior : { until: Date.now() + 60_000, count: 0 }
  check(
    current.count < 60 && (prior || windows.size < 5000),
    'Too many sign-in attempts. Try again in a minute.',
    429,
  )
  current.count++
  windows.set(peer, current)
  await next()
}
app.use('/api/auth/:provider/start', limitSignIn)
// A preflight only. Both account creation paths still check the token and lock first-owner setup.
app.post('/api/setup/verify', limit(4096), limitSignIn, async (c) => {
  const data = await c.req.json<{ setupToken?: unknown }>()
  check(await fresh(), 'This installation already has an owner.', 409)
  check(data?.setupToken === enrollment, 'That code didn’t match. Use the latest code from the server.', 403)
  return c.json({ ok: true })
})
mountEmail(app)
mountIdentity(app)
const failures = new Map<string, { until: number; count: number }>()
setInterval(() => {
  for (const [key, value] of failures) if (value.until < Date.now()) failures.delete(key)
}, 60000).unref()
for (const route of ['setup', 'login', 'join']) {
  app.post('/api/' + route, async (c) => {
    const data = await c.req.json<Record<string, any>>()
    check(data && typeof data === 'object' && !Array.isArray(data), 'Expected account details')
    const handle = str(data.email, 'email', 240).toLowerCase()
    check(failures.size < 5000 || failures.has(handle), 'Too many attempts. Try again in a minute.', 429)
    const old = failures.get(handle)
    const attempts = old && old.until > Date.now() ? old : { count: 0, until: Date.now() + 60000 }
    check(attempts.count < 10, 'Too many attempts. Try again in a minute.', 429)
    failures.set(handle, attempts)
    attempts.count++
    const user = route === 'login' ? await login(data.email, data.password) : undefined
    const raw = await sql.begin(async (tx) => {
      if (user) return session(tx, user)
      if (route === 'setup') {
        check(data.setupToken === enrollment, 'Invalid setup token', 403)
        await reserveSetup(tx)
        const p = await createPerson(tx, data)
        await setupBrand(tx, p, data)
        return session(tx, p)
      }
      const code = digest(str(data.invite, 'invitation code', 128))
      check(
        (await tx`select 1 from invitations where digest=${code} and expires>now()`).length,
        'Invitation is invalid or expired',
        403,
      )
      const p = await createPerson(tx, data)
      await acceptInvitation(tx, p, code)
      return session(tx, p)
    })
    failures.delete(handle)
    issueSession(c, raw)
    return c.json({ ok: true })
  })
}
app.post('/api/logout', async (c) => {
  const { hash } = credential(c.req.raw)
  await sql`delete from credentials where digest=${hash} and agent is null`
  deleteCookie(c, sessionCookie, { path: '/' })
  return c.json({ ok: true })
})
app.get('/api/me', async (c) => {
  if (c.req.query('optional') === '1' && !getCookie(c, sessionCookie) && !c.req.header('authorization'))
    return c.json({ signIn: await signInMethods() })
  return c.json(
    await sql.begin(async (tx) => {
      const p = await authenticate(tx, c.req.raw, true)
      return {
        actor: p,
        brands: await brandsFor(tx, p),
        ...(profile.hostedUrl ? { deployment: profile } : {}),
      }
    }),
  )
})
app.get('/api/brands/:id', async (c) =>
  c.json(
    await sql.begin(async (tx) => {
      const p = await authenticate(tx, c.req.raw, true)
      const { brand, actor } = await scope(tx, p, c.req.param('id'))
      const contentUsage =
        actor.role === 'owner'
          ? {
              used: brandBytes(brand),
              ...installationStorage,
            }
          : undefined
      const warning =
        actor.role === 'editor' ? storageWarning(brandBytes(brand), installationStorage.limit) : undefined
      const reviewers = await reviewersFor(tx, brand.id)
      const ctx = context(brand, actor, reviewers)
      brand.approvalCounts = {
        owners: reviewers.filter((r) => r.role === 'owner').length,
        editors: reviewers.filter((r) => r.role === 'editor').length,
      }
      brand.reviews = brand.reviews.map((review) => reviewView(ctx, review))
      brand.messages = visibleMessages(brand, actor)
      if (brand.personalReviews)
        brand.personalReviews = brand.personalReviews.filter((row) => row.personId === actor.id)
      return { brand, actor, asOf: new Date().toISOString(), contentUsage, storageWarning: warning }
    }),
  ),
)
app.post('/api/invites', async (c) => {
  const a = await c.req.json<Record<string, any>>(),
    code = token()
  await sql.begin(async (tx) => {
    const p = await authenticate(tx, c.req.raw, true)
    const { brand, actor } = await scope(tx, p, a.brandId)
    check(actor.role === 'owner' && ['viewer', 'editor'].includes(a.role), 'Cannot invite', 403)
    await reserve(tx, [allowance('invites:owner:' + p.id, 20), allowance('invites:brand:' + brand.id, 20)])
    await tx`insert into invitations values(${digest(code)},${brand.id},${a.role},now()+interval '24 hours')`
  })
  return c.json({ code })
})
mountAgentPermissions(app)
app.post('/api/agents', async (c) => {
  const a = await c.req.json<Record<string, any>>(),
    raw = 'dbb_' + token(),
    id = crypto.randomUUID(),
    name = str(a.name, 'agent name', 80)
  check(Array.isArray(a.brandIds) && a.brandIds.length > 0 && a.brandIds.length <= 100, 'Select brands')
  await sql.begin(async (tx) => {
    const p = await authenticate(tx, c.req.raw, true)
    await reserve(tx, [
      allowance('connections:owner:' + p.id, 20),
      allowance('connections:day:' + p.id, 100, 1, 86400000),
    ])
    check(a.bookOnly === undefined || typeof a.bookOnly === 'boolean', 'Invalid access.')
    await tx`insert into credentials(digest,person,agent,name,expires,book_only,handoff_blocked)
       values(${digest(raw)},${p.id},${id},${name},now()+interval '90 days',${!!a.bookOnly},${!!a.bookOnly || a.handoffBlocked === true})`
    for (const bid of [...new Set<string>(a.brandIds)].sort()) {
      const { brand, actor, edit } = await scope(tx, p, bid, true)
      check(actor.role === 'owner', 'Only brand owners can connect agents', 403)
      await tx`insert into grants(agent,brand) values(${id},${bid})`
      context(brand, actor).event('agent.connected', name)
      await persist(tx, brand, { edit })
    }
  })
  return c.json({ id, name, token: raw })
})
app.delete('/api/agents/:id', async (c) => {
  const id = c.req.param('id')
  await sql.begin(async (tx) => {
    const p = await authenticate(tx, c.req.raw, true)
    const [agent] = await tx`select name from credentials where person=${p.id} and agent=${id} for update`
    check(agent, 'No matching connection', 404)
    for (const g of await tx`select brand from grants where agent=${id} order by brand`) {
      const { brand, actor, edit } = await scope(tx, p, g.brand, true)
      releaseAgent(brand, id, new Date().toISOString())
      context(brand, actor).event('agent.revoked', agent.name)
      await persist(tx, brand, { edit, removingAccess: true })
    }
    await tx`delete from credentials where agent=${id}`
  })
  return c.json({ ok: true })
})
app.post('/api/tools/:name', async (c) =>
  c.json(await invoke(c.req.raw, c.req.param('name'), await c.req.json<Record<string, any>>())),
)
// Charge the actual range before opening storage. The shared asset handlers
// check live access again when serving the immutable file.
async function meterDownload(req: Request, id: string, assetId: string, inline: boolean) {
  if (!req.headers.has('authorization') || req.method === 'HEAD') return
  await sql.begin(async (tx) => {
    const p = await authenticate(tx, req)
    const { brand, actor } = await scope(tx, p, id)
    const task = mediaAssignment(req)
    if (task) {
      const work = requireMediaTask(context(brand, actor), task.workId, task.version)
      check(work.media.referenceIds.includes(assetId), 'Reference unavailable.', 403)
    }
    const asset = brand.assets.find((a) => a.id === assetId)
    if (!asset || (inline && asset.size > 10 * MiB)) return
    const range = req.headers.get('Range')
    let bytes = asset.size
    if (!inline && range && !req.headers.has('If-Range')) {
      const span = singleRange(range, bytes)
      if (!span) return
      bytes = span.end - span.start + 1
    }
    await reserve(tx, [allowance('downloadBytes:brand:' + id, 8 * GiB, bytes, 3600000)])
  })
}

mountMcp(
  app,
  agentTools,
  invoke,
  async (req) => {
    check(req.headers.has('authorization'), 'Agent token required', 401)
    await sql.begin(async (tx) => {
      await authenticate(tx, req)
    })
  },
  async (req, brandId, assetId) => {
    await meterDownload(req, brandId, assetId, true)
    return getAsset(req, brandId, assetId)
  },
  mcpInstallations,
)
app.post('/api/brands/:id/assets', async (c) => {
  const id = c.req.param('id')
  const task = mediaAssignment(c.req.raw)
  const { used, delivery } = await sql.begin(async (tx) => {
    const p = await authenticate(tx, c.req.raw, !task)
    const { actor, brand } = await scope(tx, p, id)
    check(actor.role !== 'viewer', 'This brand is read-only', 403)
    const used = brandBytes(brand)
    if (!task) return { used }
    check(actor.kind === 'agent', 'Agent token required.', 403)
    const { workId, version } = task
    const work = requireMediaTask(context(brand, actor), workId, version)
    // Reserve before accepting bytes. A chunked request without a known
    // length reserves the maximum and cannot overrun the reservation.
    const length = Number(c.req.header('content-length') ?? maxAssetBytes)
    check(Number.isSafeInteger(length) && length > 0, 'Invalid upload size.')
    const reserved = Math.min(maxAssetBytes, length)
    await reserve(tx, [
      allowance('uploads:agent:' + actor.id, 12),
      allowance('uploads:brand:' + id, 36),
      allowance('uploadBytes:brand:' + id, 4 * GiB, reserved, 3600000),
    ])
    return { used, delivery: { workId, version, agentId: actor.id, kind: work.media.kind, reserved } }
  })
  const capacity = installationStorage.limit
  const assetId = crypto.randomUUID()
  const key = id + '/' + assetId
  let staged = false
  try {
    // Stream outside the transaction. Recheck access, quota and the assignment
    // under the brand lock in case they changed while the file was in flight.
    const file = await receiveAsset(
      c.req.raw,
      Math.min(capacity - used, delivery?.reserved ?? maxAssetBytes),
      quotaMessage(capacity),
      async (stream) => {
        const size = await putStream(key, stream)
        staged = true
        return size
      },
      delivery?.kind,
    )
    const asset = { id: assetId, key, ...file }
    const result = await sql.begin(async (tx) => {
      const p = await authenticate(tx, c.req.raw, !delivery)
      const { brand, actor, edit } = await scope(tx, p, id, true)
      const ctx = context(brand, actor)
      brand.assets.unshift(asset)
      ctx.event('asset.uploaded', asset.name)
      if (delivery) {
        check(actor.kind === 'agent' && actor.id === delivery.agentId, 'Agent token required.', 403)

        finishMediaTask(ctx, delivery.workId, delivery.version, asset)
      }
      await persist(tx, brand, { edit })
      return delivery ? { id: assetId, ...file, path: '/api/brands/' + id + '/assets/' + assetId } : asset
    })
    staged = false
    return c.json(result)
  } catch (e) {
    if (staged) await remove(key).catch(() => {})
    throw e
  }
})
app.get('/api/brands/:id/assets/:asset', async (c) => {
  const { id, asset } = c.req.param()
  await meterDownload(c.req.raw, id, asset, false)
  return serveAsset(c.req.raw, id, asset)
})
app.get('/api/brands/:id/export', async (c) => {
  const brand = await sql.begin(async (tx) => {
    const p = await authenticate(tx, c.req.raw, true)
    const { brand, actor } = await scope(tx, p, c.req.param('id'))
    check(actor.role === 'owner', 'Owner access required', 403)
    brand.messages = visibleMessages(brand, actor)
    delete brand.personalReviews
    return brand
  })
  const contentOnly = c.req.query('files') === 'exclude'
  return new Response(
    exportStream(contentOnly ? withoutFiles(brand) : brand, readStream, maxArchiveStorage),
    {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition':
          'attachment; filename="brand-' + brand.id + (contentOnly ? '-content' : '') + '.zip"',
      },
    },
  )
})
app.post('/api/import', async (c) => {
  await sql.begin(async (tx) => authenticate(tx, c.req.raw, true))
  const capacity = installationStorage.limit
  return withImport(
    c.req.raw,
    async (_, file) => {
      check(file, 'Choose a brand archive')
      return c.json(
        await restoreCopy(
          file,
          (brand) =>
            sql.begin(async (tx) => {
              const p = await authenticate(tx, c.req.raw, true)
              return insert(tx, p.id, brand)
            }),
          capacity,
        ),
      )
    },
    capacity,
  )
})
mountMembers(app)
await init()
await initStorage()
app.all('/api/*', (c) => c.json({ error: 'Unknown endpoint' }, 404))
app.use('/*', serveStatic({ root: './dist', rewriteRequestPath: policyPath }))
app.get('/assets/*', (c) => c.notFound())
app.get('*', serveStatic({ path: './dist/index.html' }))
const server = serve({ fetch: app.fetch, port: Number(process.env.PORT || 3000) }, (info) =>
  console.log('Brain listening on', info.port),
)

// Large transfers stream to disk and can outlast Node's default request timeout.
if ('requestTimeout' in server) server.requestTimeout = 4 * 60 * 60 * 1000
