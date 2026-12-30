import { uploadAsset } from './uploadAsset.js'
import { websiteCandidates } from './website.js'
import { safetyChange } from '../domain/agentSafety.js'
import { proposalTools } from './proposals.js'
import { accessHash, challenge, dedicatedPath } from './mcpOAuth.js'
import { Hono } from 'hono'
import { agentPermissions, brandGrant, brandGrantList } from '../domain/agentPermissions.js'
import { z } from 'zod'
import { grantedTools, hostedTools, type Grants } from './agentTools.js'
import { check, type Args, type Tools } from '../domain/types.js'
import { moduleKeys } from '../domain/modules.js'
import { mountMcp } from '../server/mcp.js'
import { buildMcpCatalog, type ReadInstallations } from '../server/mcpCatalog.js'
import { digest, gateway, session, token } from './auth.js'

const issue = z.strictObject({
  name: z.string().trim().min(1).max(80),
  additionalBrand: brandGrant.optional(),
  additionalBrands: brandGrantList.optional(),
  brandIds: z.tuple([z.string().trim().min(1).max(128)]),
  modules: z.array(z.enum(moduleKeys)).max(moduleKeys.length).default([]),
  handoffBlocked: z.boolean().optional(),
  independent: z.boolean().default(false),
  outcomes: z.boolean().optional(),
  media: z.boolean().default(false),
  briefs: z.boolean().optional(),
  reporter: z.literal(false).default(false),
})

export function credential(req: Request) {
  const url = new URL(req.url)
  const oauth = req.headers.get('authorization')?.match(/^Bearer (dbm_[\w-]{43}(?:\.[\w-]{43})?)$/i)?.[1]
  if (oauth && (url.pathname === '/mcp' || dedicatedPath.test(url.pathname)))
    return accessHash(oauth, url.origin + url.pathname)
  check(!url.pathname.startsWith('/mcp/'), 'OAuth required', 401)
  const raw = req.headers.get('authorization')?.match(/^Bearer (dbb_[\w-]{43})$/i)?.[1]
  check(raw, 'Agent token required', 401)
  return digest(raw)
}

async function person(req: Request) {
  check(!req.headers.has('authorization'), 'A human session is required.', 403)
  return (await session(req)).person
}

const installations: ReadInstallations = async (req, brandId) => {
  const {
    rows,
    allowed,
  }: { rows: { module: string; installationId: string; version: number }[]; allowed?: string[] } =
    await gateway('agent:installations', { hash: credential(req), brandId })
  const modules = new Map(
    rows.map(({ module, installationId, version }) => [module, { installationId, settingsVersion: version }]),
  )
  return allowed ? Object.assign(modules, { allowed: new Set(allowed) }) : modules
}

async function invoke(req: Request, name: string, args: Args) {
  check(Object.hasOwn(hostedTools, name), 'Unknown operation', 404)
  // Nested batch entries are ordered by the strict schema. Bind retries to the same operation
  // and arguments regardless of JSON field order or HTTP versus MCP transport.
  const fields = Object.entries(args).sort(([a], [b]) => a.localeCompare(b))
  const commandHash = digest(JSON.stringify([name, fields]))
  if (name === 'upload_asset') return uploadAsset(credential(req), args, commandHash)
  const download = name === 'get_asset' ? token() : undefined
  const result = await gateway('agent:tool', {
    ...(download && { downloadHash: digest(download) }),
    hash: credential(req),
    name,
    args,
    commandHash,
    effectHash: digest(JSON.stringify([name, fields.filter(([k]) => k !== 'requestId')])),
    publicOrigin: process.env.PUBLIC_ORIGIN,
  })
  if (download) {
    const path =
      '/api/brands/' +
      encodeURIComponent(args.brandId) +
      '/assets/' +
      encodeURIComponent(result.id) +
      '/download'
    return { ...result, downloadUrl: process.env.PUBLIC_ORIGIN + path + '?ticket=' + download }
  }
  if (name === 'extract_brand_identity') return websiteCandidates(result.url)
  const base = process.env.PUBLIC_ORIGIN + '/#/' + args.brandId
  if (name === 'draft_playbook') return { ...result, playbookUrl: base + '/playbooks/' + result.id }
  const withReviewLink = (item: Args) =>
    item.reviewId ? { ...item, reviewUrl: base + '/reviews/' + item.reviewId } : item
  if (name === 'propose_records') return { results: result.results.map(withReviewLink) }
  return Object.hasOwn(proposalTools, name) ? withReviewLink(result) : result
}

export function mountCloudMcp(app: Hono) {
  app.post('/api/agents', async (c) => {
    const owner = await person(c.req.raw)
    const input = issue.safeParse(await c.req.json())
    check(input.success, 'Choose a primary brand, an agent name and valid permissions.')
    const {
      name,
      brandIds: [brandId],
      modules,
      independent,
      outcomes,
      reporter,
      media,
      briefs,
    } = input.data
    const raw = 'dbb_' + token()
    const created = await gateway('agent:create', {
      person: owner,
      name,
      brandId,
      modules: [...new Set(modules)],
      independent,
      outcomes,
      reporter,
      media,
      briefs,
      handoffBlocked: input.data.handoffBlocked,
      additionalBrand: input.data.additionalBrand,
      additionalBrands: input.data.additionalBrands,
      hash: digest(raw),
    })
    return c.json({ ...created, token: raw })
  })
  app.post('/api/agents/:id/safety', async (c) => {
    const owner = await person(c.req.raw)
    const input = safetyChange.safeParse(await c.req.json())
    check(input.success, 'Choose a valid agent control.')
    return c.json(await gateway('agent:safety', { ...input.data, person: owner, id: c.req.param('id') }))
  })
  app.post('/api/agents/:id/permissions', async (c) => {
    const owner = await person(c.req.raw)
    const input = agentPermissions.safeParse(await c.req.json())
    check(input.success, 'Choose valid agent permissions.')
    return c.json(await gateway('agent:permissions', { ...input.data, person: owner, id: c.req.param('id') }))
  })
  app.post('/api/agents/:id/rotate', async (c) => {
    const owner = await person(c.req.raw)
    const input = agentPermissions.safeParse(await c.req.json())
    check(input.success && !input.data.update, 'Choose the agent’s brand.')
    const { brandId } = input.data
    const raw = 'dbb_' + token()
    await gateway('agent:rotate', { person: owner, id: c.req.param('id'), brandId, hash: digest(raw) })
    return c.json({ token: raw })
  })
  app.delete('/api/agents/:id', async (c) =>
    c.json(await gateway('agent:revoke', { person: await person(c.req.raw), id: c.req.param('id') })),
  )

  const catalog = buildMcpCatalog(hostedTools)
  app.post('/api/tools/:name', async (c, next) => {
    if (!c.req.raw.headers.has('authorization')) return next()
    credential(c.req.raw)
    const target = c.req.param('name')
    check(Object.hasOwn(hostedTools, target), 'Unknown operation', 404)
    const { name, args } = catalog.resolve(target, await c.req.json())
    return c.json(await invoke(c.req.raw, name, args))
  })

  // Only immutable definitions are shared. Select a catalog after checking
  // this POST's credential, including for initialization and native tools/list.
  const authenticated = new WeakSet<Request>()
  function endpoint(tools: Tools) {
    // Match the shared transport without rewriting the request used for audience checks.
    const router = new Hono({ getPath: () => '/mcp' })
    router.use('*', async (c, next) => {
      await next()
      c.header('Cache-Control', 'private, no-store')
      c.header('Referrer-Policy', 'no-referrer')
    })
    mountMcp(
      router,
      tools,
      invoke,
      async (req) => {
        check(authenticated.delete(req), 'Invalid agent token', 401)
      },
      undefined,
      installations,
      // The OAuth plugin must expose each operation with its own schema and hints.
      (req) => /^Bearer dbm_/i.test(req.headers.get('authorization') ?? ''),
    )
    return router
  }
  // Cache by permission combination only. Each request authenticates its own token.
  const catalogs = new Map<string, ReturnType<typeof endpoint>>()
  function granted(g: Grants = {}) {
    const key = JSON.stringify([
      !!g.media,
      !!g.outcomes,
      !!g.briefs,
      !!g.independent,
      !!g.proposals,
      !!g.hasModules,
      !!g.reviews,
    ])
    let router = catalogs.get(key)
    if (!router) {
      router = endpoint(grantedTools(g))
      catalogs.set(key, router)
    }
    return router
  }
  app.on('ALL', ['/mcp', '/mcp/:bot'], async (c) => {
    if (c.req.path !== '/mcp' && !dedicatedPath.test(new URL(c.req.url).pathname)) return c.notFound()
    const req = c.req.raw
    if (req.method !== 'POST') return granted().fetch(req)
    try {
      const access = await gateway('agent:auth', { hash: credential(req) })
      authenticated.add(req)
      return granted(access).fetch(req)
    } catch (error) {
      if ((error as { status?: number }).status !== 401) throw error
      return c.json({ error: 'Invalid agent token' }, 401, {
        'WWW-Authenticate':
          process.env.BRAIN_CONVEX_SELF_HOSTED === '1' && !process.env.VERCEL ? 'Bearer' : challenge(req),
      })
    }
  })
}
