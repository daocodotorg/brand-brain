import { brandGrant, brandGrantList } from '../domain/agentPermissions.js'
import { createHash } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { OAuthClientMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js'
import { z } from 'zod'
import { check } from '../domain/types.js'
import { digest, gateway, session, token } from './auth.js'

const issuer = () => process.env.PUBLIC_ORIGIN!
const resource = () => issuer() + '/mcp'
const resources = () => [resource()]
const metadataPath = '/.well-known/oauth-protected-resource/mcp'
const base = '/api/mcp/'
const methods = ['none', 'client_secret_post', 'client_secret_basic']
const grants = ['authorization_code', 'refresh_token']
const scope = 'brain'
const opaque = /^[A-Za-z0-9_-]{43}$/
export const dedicatedPath = /^\/mcp\/[A-Za-z0-9_-]{43}$/
const botBase = () => resource()
function validResource(value: string) {
  return (
    resources().includes(value) ||
    (!!value && value.startsWith(botBase() + '/') && opaque.test(value.slice(botBase().length + 1)))
  )
}
const cookie = 'brain_connect'
const loopback = ['localhost', '127.0.0.1', '[::1]']
const expired = 'This connection request expired. Connect again from your agent.'
export function challenge(req: Request) {
  return (
    'Bearer resource_metadata="' +
    issuer() +
    '/.well-known/oauth-protected-resource' +
    new URL(req.url).pathname +
    '", scope="' +
    scope +
    '"'
  )
}

// Separate the OAuth audience from manual tokens, even on shared infrastructure.
export const accessHash = (raw: string, audience = resource()) => digest(audience + '\n' + raw)

function callback(value: string) {
  const url = URL.parse(value)
  return (
    url &&
    value.length <= 2048 &&
    /^https?:\/\/[^/]/i.test(value) &&
    !/[#\s\\\p{C}]/u.test(value) &&
    !url.username &&
    !url.password &&
    !['code', 'state', 'error', 'iss'].some((k) => url.searchParams.has(k)) &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && loopback.includes(url.hostname)))
  )
}

// Native clients can bind a new loopback port each time they start. Keep the
// scheme, literal host, path and query identical to registration (RFC 8252).
function matchesCallback(registered: string, requested: string) {
  if (registered === requested) return true
  const localPort = /^(http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost))(?::\d+)?(?=[/?]|$)/
  return (
    localPort.test(registered) && registered.replace(localPort, '$1') === requested.replace(localPort, '$1')
  )
}

function params(input: URLSearchParams) {
  const result: Record<string, string> = Object.create(null)
  for (const [key, value] of input) {
    check(!Object.hasOwn(result, key) && value.length <= 4096, 'invalid_request')
    result[key] = value
  }
  return result
}

function flowKey(c: Context, id: unknown) {
  const nonce = getCookie(c, cookie)
  check(typeof id === 'string' && opaque.test(id) && nonce && opaque.test(nonce), expired)
  return digest(nonce + ':' + id)
}

export async function connection(c: Context, id: unknown, person?: string) {
  const key = flowKey(c, id)
  const info = await gateway('mcp:flow', { key, resource: resource(), person })
  return { ...info, key }
}

const grantSchema = z
  .strictObject({
    actorId: z.string().min(1),
    additionalBrand: brandGrant.optional(),
    additionalBrands: brandGrantList.optional(),
    agent: z.string().trim().min(1).max(80),
    brandId: z.string().min(1).max(128).optional(),
    brand: z.string().trim().min(1).max(100).optional(),
    independent: z.boolean().default(false),
    briefs: z.boolean(),
    outcomes: z.boolean(),
    proposals: z.boolean(),
    learning: z
      .strictObject({
        mode: z.enum(['suggest', 'adapt']),
        policyVersion: z.number().int().nonnegative(),
        corrections: z.boolean(),
        results: z.boolean(),
      })
      .optional(),
    installations: z.strictObject({}),
  })
  .refine((g) => !g.independent || (g.briefs && g.outcomes))
  .refine((g) => !g.learning || (g.independent && (g.learning.corrections || g.learning.results)))

async function registration(c: Context) {
  const parsed = OAuthClientMetadataSchema.safeParse(await c.req.json())
  check(parsed.success, 'invalid_client_metadata')
  const {
    redirect_uris,
    client_name,
    grant_types,
    response_types,
    token_endpoint_auth_method = 'client_secret_basic',
  } = parsed.data
  check(
    redirect_uris.length && redirect_uris.length <= 8 && redirect_uris.every(callback),
    'invalid_redirect_uri',
  )
  check(
    methods.includes(token_endpoint_auth_method) &&
      (!grant_types ||
        (grant_types.length <= grants.length &&
          grant_types.includes('authorization_code') &&
          grant_types.every((g) => grants.includes(g)))) &&
      (!response_types || (response_types.length === 1 && response_types[0] === 'code')) &&
      (!client_name || (client_name.length <= 80 && !/[\p{C}]/u.test(client_name))),
    'invalid_client_metadata',
  )
  const client_id = token()
  const client_secret = token_endpoint_auth_method === 'none' ? undefined : token()
  const issued = Math.floor(Date.now() / 1000)
  const metadata = {
    client_name: client_name?.trim() || 'MCP client',
    redirect_uris,
    token_endpoint_auth_method,
    response_types: ['code'],
    grant_types: grant_types ?? grants,
    scope,
  }
  await gateway('mcp:register', {
    client: client_id,
    metadata: {
      ...metadata,
      secret: client_secret && digest(client_secret),
      resource: resource(),
    },
  })
  return c.json(
    {
      ...metadata,
      client_id,
      client_id_issued_at: issued,
      client_secret,
      ...(client_secret && { client_secret_expires_at: issued + 365 * 86400 }),
    },
    201,
  )
}

async function registered(client: string) {
  check(client && opaque.test(client), 'invalid_client')
  const record = await gateway('mcp:client', { client })
  check(record && record.resource === resource(), 'invalid_client')
  return record
}

async function authorize(c: Context) {
  const p = params(new URL(c.req.url).searchParams)
  const client = await registered(p.client_id)
  check(
    callback(p.redirect_uri) &&
      client.redirect_uris.some((uri: string) => matchesCallback(uri, p.redirect_uri)),
    'invalid_redirect_uri',
  )
  check(
    p.response_type === 'code' &&
      p.code_challenge_method === 'S256' &&
      opaque.test(p.code_challenge) &&
      validResource(p.resource),
    'invalid_request',
  )
  check(!p.scope || p.scope === scope, 'invalid_scope')
  const id = token()
  const current = getCookie(c, cookie)
  const nonce = current && opaque.test(current) ? current : token()
  await gateway('mcp:begin', {
    key: digest(nonce + ':' + id),
    flow: {
      client: p.client_id,
      name: client.client_name,
      redirect: p.redirect_uri,
      state: p.state,
      challenge: p.code_challenge,
      ...(!resources().includes(p.resource) && { dedicated: true }),
      resource: p.resource,
    },
  })
  setCookie(c, cookie, nonce, {
    path: '/api',
    maxAge: 900,
    httpOnly: true,
    sameSite: 'Lax',
    secure: issuer().startsWith('https:'),
  })
  return c.redirect('/?connect=' + id + '#signin')
}

async function authenticateClient(c: Context, p: Record<string, string>) {
  const header = c.req.header('authorization')
  let id = p.client_id,
    secret = p.client_secret
  if (header) {
    check(/^Basic [A-Za-z0-9+/]+=*$/i.test(header) && !secret, 'invalid_client')
    const parts = Buffer.from(header.slice(6), 'base64').toString().split(':')
    check(parts.length === 2 && (!id || id === parts[0]), 'invalid_client')
    ;[id, secret] = parts
  }
  const client = await registered(id)
  const method = header ? 'client_secret_basic' : secret ? 'client_secret_post' : 'none'
  check(
    method === client.token_endpoint_auth_method &&
      (!client.secret || (secret && digest(secret) === client.secret)),
    'invalid_client',
  )
  return { client: id, refresh: client.grant_types.includes('refresh_token') }
}

async function exchange(c: Context) {
  check(
    c.req.header('content-type')?.split(';')[0] === 'application/x-www-form-urlencoded',
    'invalid_request',
  )
  const p = params(new URLSearchParams(await c.req.text()))
  const { client, refresh } = await authenticateClient(c, p)
  if (c.req.path === base + 'revoke') {
    check(p.token, 'invalid_request')
    // Revocation can omit resource. Dedicated credentials carry their public route ID.
    const [, bot] = p.token.split('.')
    for (const audience of bot && opaque.test(bot) ? [botBase() + '/' + bot] : resources()) {
      await gateway('mcp:revoke', {
        client,
        resource: audience,
        presented: /^dbm_[\w-]{43}(?:\.[\w-]{43})?$/.test(p.token)
          ? accessHash(p.token, audience)
          : digest(p.token),
      })
    }
    return c.body(null, 200)
  }
  check(validResource(p.resource), 'invalid_target')
  check(!p.scope || p.scope === scope, 'invalid_scope')
  const renewing = p.grant_type === 'refresh_token'
  check(renewing ? refresh : p.grant_type === 'authorization_code', 'unsupported_grant_type')
  const suffix = resources().includes(p.resource) ? '' : '.' + p.resource.slice(botBase().length + 1)
  const access = 'dbm_' + token() + suffix,
    next = token() + suffix
  const data = {
    client,
    resource: p.resource,
    hash: accessHash(access, p.resource),
    refreshHash: digest(next),
  }
  let result
  if (renewing) {
    check(
      p.refresh_token &&
        p.refresh_token.endsWith(suffix) &&
        opaque.test(p.refresh_token.slice(0, p.refresh_token.length - suffix.length)),
      'invalid_grant',
    )
    result = await gateway('mcp:refresh', { ...data, presented: digest(p.refresh_token) })
  } else {
    check(
      p.code &&
        opaque.test(p.code) &&
        p.code_verifier &&
        /^[\w.~-]{43,128}$/.test(p.code_verifier) &&
        p.redirect_uri,
      'invalid_grant',
    )
    result = await gateway('mcp:exchange', {
      ...data,
      code: digest(p.code),
      redirect: p.redirect_uri,
      challenge: createHash('sha256').update(p.code_verifier).digest('base64url'),
    })
  }
  check(result, 'invalid_grant')
  return c.json({
    access_token: access,
    token_type: 'Bearer',
    expires_in: result.expiresIn,
    ...(refresh && { refresh_token: next }),
    scope,
  })
}

export function mountMcpOAuth(app: Hono) {
  for (const path of [metadataPath, '/.well-known/oauth-protected-resource', metadataPath + '/:bot']) {
    app.get(path, (c) => {
      const bot = c.req.param('bot')
      if (bot && !opaque.test(bot)) return c.notFound()
      return c.json({
        resource: resource() + (bot ? '/' + bot : ''),
        authorization_servers: [issuer()],
        scopes_supported: [scope],
        resource_name: 'Daoco Brand Brain',
      })
    })
  }
  app.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: issuer(),
      authorization_endpoint: issuer() + base + 'authorize',
      registration_endpoint: issuer() + base + 'register',
      token_endpoint: issuer() + base + 'token',
      revocation_endpoint: issuer() + base + 'revoke',
      token_endpoint_auth_methods_supported: methods,
      revocation_endpoint_auth_methods_supported: methods,
      response_types_supported: ['code'],
      grant_types_supported: grants,
      scopes_supported: [scope],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    }),
  )
  app.post(base + 'dedicated', async (c) => {
    check(c.req.header('origin') === issuer() && !c.req.header('authorization'), 'Invalid origin.', 403)
    const { person } = await session(c.req.raw)
    const { brandId } = await c.req.json<Record<string, unknown>>()
    const url = botBase() + '/' + token()
    await gateway('mcp:dedicated', { person, brandId, resource: url })
    return c.json({ url })
  })
  app.post(base + 'register', registration)
  app.get(base + 'authorize', authorize)
  app.post(base + 'token', exchange)
  app.post(base + 'revoke', exchange)

  app.get(base + 'connection', async (c) => {
    const person = c.req.query('signedIn') === '1' ? (await session(c.req.raw)).person : undefined
    const { name, redirect, inviteOnly, dedicated, primary } = await connection(c, c.req.query('id'), person)
    return c.json({ name, destination: new URL(redirect).host, inviteOnly, dedicated, primary })
  })
  app.get(base + 'modules', async (c) => {
    check(!c.req.header('authorization'), 'A human session is required.', 403)
    await connection(c, c.req.query('id'))
    const { person } = await session(c.req.raw)
    return c.json(
      await gateway('mcp:modules', {
        person,
        brandId: c.req.query('brandId'),
        withLearning: c.req.query('learning') === '1',
      }),
    )
  })
  app.post(base + 'decide', async (c) => {
    check(c.req.header('origin') === issuer() && !c.req.header('authorization'), 'Invalid origin.', 403)
    const body = await c.req.json<Record<string, unknown>>()
    const key = flowKey(c, body.id)
    const code = token()
    let person, grant
    if (body.allow !== false) {
      const parsed = grantSchema.safeParse(body.grant)
      check(body.allow === true && parsed.success, 'Check the brand and permissions.')
      person = (await session(c.req.raw)).person
      grant = parsed.data
      check(person === grant.actorId, 'Your account changed. Reload and try again.', 403)
    }
    const { redirect, state } = await gateway('mcp:decide', {
      key,
      resource: resource(),
      person,
      grant,
      code: digest(code),
    })
    const url = new URL(redirect)
    if (state !== undefined) url.searchParams.set('state', state)
    url.searchParams.set('iss', issuer())
    if (grant) url.searchParams.set('code', code)
    else url.searchParams.set('error', 'access_denied')
    return c.json({ url: url.href })
  })
}
