import { connection, mountMcpOAuth } from './mcpOAuth.js'
import { createHmac, randomInt } from 'node:crypto'
import { waitUntil, ipAddress } from '@vercel/functions'
import { Hono, type Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { check, str } from '../domain/types.js'
import { mountCloudMcp, credential } from './mcp.js'
import { readMedia, uploadMedia, uploadPart } from './media.js'
import { checkMedia, mediaPartBudget, mediaPartSize, singleUploadLimit } from './mediaRules.js'
import { configuredProviders, beginOAuth, finishOAuth, type Provider } from '../server/oauth.js'
import { cookieName, digest, establish, gateway, session, signOut, token } from './auth.js'

const selfHosted = process.env.BRAIN_CONVEX_SELF_HOSTED === '1' && !process.env.VERCEL
const deployment = {
  edition: selfHosted ? 'self-hosted' : 'hosted',
  candidate: true,
}
const address = (value: unknown) => {
  const result = z.string().trim().max(240).toLowerCase().pipe(z.email()).safeParse(value)
  check(result.success, 'Enter a valid email.')
  return result.data
}
const inviteHash = (value: unknown) => digest(str(value, 'invitation code', 128))
const emailEnabled = () =>
  (selfHosted && process.env.BRAIN_LOCAL_INBOX === '1') ||
  !!(process.env.RESEND_API_KEY && process.env.BRAIN_FROM)
const methods = () => ({
  candidate: true,
  deployment,
  setup: false,
  localInbox: selfHosted && process.env.BRAIN_LOCAL_INBOX === '1',
  providers: configuredProviders(),
  email: emailEnabled(),
})
// Only a Hosted authorization request bound to this browser can start an
// account without an invitation. Normal sign-in keeps its existing behavior.
async function mcpFlowKey(c: Context, id: unknown) {
  if (id === undefined) return
  check(!selfHosted, 'Hosted connection required.', 403)
  // Still validate the browser binding when only existing accounts may sign in.
  const flow = await connection(c, id)
  return flow.inviteOnly ? undefined : flow.key
}
const origin = () => process.env.PUBLIC_ORIGIN
const invalid = 'Invalid or expired code. Request a new code and try again.'
export function binding(purpose: string, email: string, invite?: string) {
  return digest(JSON.stringify([purpose, email, invite]))
}
export function verifier(binding: string, code: string) {
  const secret = process.env.BETTER_AUTH_SECRET
  check(secret && secret.length >= 32, 'Email sign-in unavailable.', 503)
  return createHmac('sha256', secret)
    .update('email:' + binding + ':' + code)
    .digest('hex')
}
async function send(email: string, code: string) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.BRAIN_FROM,
      to: [email],
      subject: 'Your Daoco sign-in code',
      text:
        'Enter ' +
        code +
        ' in Daoco. This code expires in 10 minutes. Never share it. If you didn’t request it, ignore this email.',
    }),
  })
  check(response.ok, 'Couldn’t send the code. Try again.', 503)
}
async function authenticated(c: Context) {
  check(!c.req.header('authorization'), 'A human session is required.', 403)
  const { person } = await session(c.req.raw)
  return person
}
async function mediaScope(c: Context) {
  const brandId = str(c.req.param('id'), 'brand', 128)
  if (!c.req.raw.headers.has('authorization')) {
    return { brandId, person: await authenticated(c), library: c.req.header('x-daoco-library') === '1' }
  }
  const workId = c.req.header('x-daoco-media-request')
  const version = c.req.header('x-daoco-media-version')
  check(
    workId && workId.length <= 128 && version && /^[1-9]\d{0,14}$/.test(version),
    'A current media assignment is required.',
    403,
  )
  return { brandId, agentHash: credential(c.req.raw), task: { workId, version: Number(version) } }
}

async function signed(c: Context, result: any) {
  c.header('Set-Cookie', await establish(result.person))
  return { ok: true, brand: result.brand }
}

function mcpCredential(req: Request) {
  try {
    return credential(req)
  } catch (error) {
    // Missing or malformed credentials share the anonymous IP allowance.
    // Leave the actual 401 and authentication challenge to the MCP route.
    if ((error as { status?: number }).status !== 401) throw error
  }
}

export function cloudApp(deliver = send, exchange = finishOAuth) {
  const app = new Hono()
  app.onError((e: any, c) => {
    const status = e.status ?? (e instanceof SyntaxError ? 400 : 500)
    if (status === 429) c.header('Retry-After', /Retry after (\d+) seconds/.exec(e.message)?.[1] ?? '60')
    if (/^\/api\/mcp\/(authorize|register|token|revoke)$/.test(c.req.path)) {
      const error =
        status >= 500
          ? 'server_error'
          : status === 429
            ? 'temporarily_unavailable'
            : /^([a-z]+_)+[a-z]+$/.test(e.message)
              ? e.message
              : status === 400
                ? 'invalid_request'
                : 'invalid_grant'
      return c.json({ error }, status >= 500 || status === 429 ? status : 400)
    }
    if (status >= 500) console.error('Hosted request failed', c.req.method, c.req.path, status)
    return c.json(
      { error: e.status ? e.message : status === 400 ? 'Invalid request.' : 'Workspace unavailable.' },
      status,
    )
  })
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('Referrer-Policy', 'no-referrer')
    const returning =
      c.req.method === 'GET' && /^\/api\/(auth\/(google|x)\/callback|mcp\/authorize)$/.test(c.req.path)
    check(origin() && new URL(c.req.url).origin === origin(), 'Invalid host.', 403)
    const source = c.req.header('origin')
    check(
      returning || ((!source || source === origin()) && c.req.header('sec-fetch-site') !== 'cross-site'),
      'Invalid origin.',
      403,
    )
    if (
      c.req.method === 'POST' &&
      (c.req.path === '/mcp' ||
        c.req.path.startsWith('/mcp/') ||
        (c.req.path.startsWith('/api/tools/') && c.req.raw.headers.has('authorization')))
    ) {
      const retryAfter = await gateway('limitMcp', {
        ip: digest(ipAddress(c.req.raw) ?? 'unknown'),
        hash: mcpCredential(c.req.raw),
      })
      if (retryAfter)
        return c.json(
          {
            error: `Too many MCP requests. Retry after ${retryAfter} seconds. Reuse the same requestId for a write.`,
          },
          429,
          { 'Retry-After': String(retryAfter) },
        )
    } else if ((c.req.method === 'POST' && !c.req.path.startsWith('/api/tools/')) || returning) {
      const ip = digest(ipAddress(c.req.raw) ?? 'unknown')
      // Keep a pre-authentication IP bound without charging each 2 MiB part
      // against sign-in, upload creation and other ordinary requests.
      if (c.req.path === '/api/mcp/register')
        await gateway('limit', { bucket: 'registration:' + ip, limit: 10 })
      const part = /^\/api\/brands\/[^/]+\/assets\/uploads\/[^/]+\/\d+$/.test(c.req.path)
      await gateway(
        'limit',
        part ? { bucket: 'media-ip:' + ip, limit: 2 * mediaPartBudget } : { bucket: ip, limit: 60 },
      )
    }
    await next()
  })
  // Keep file requests below the hosted body limit. All JSON routes retain
  // the smaller limit, including creation and cancellation of large uploads.
  app.post(
    '/api/brands/:id/assets',
    bodyLimit({
      maxSize: singleUploadLimit + 65536,
      onError: (c) => c.json({ error: 'Upload files over 4 MiB in parts.' }, 413),
    }),
    async (c) => c.json(await uploadMedia(c.req.raw, await mediaScope(c))),
  )
  const uploads = '/api/brands/:id/assets/uploads'
  app.post(
    `${uploads}/:upload/:part`,
    bodyLimit({
      maxSize: mediaPartSize,
      onError: (c) => c.json({ error: 'File part too large.' }, 413),
    }),
    async (c) => {
      const scope = await mediaScope(c)
      await gateway('limit', {
        bucket: 'media-person:' + digest(scope.person ?? scope.agentHash),
        limit: mediaPartBudget,
      })
      return c.json(await uploadPart(c.req.raw, scope, c.req.param('upload'), c.req.param('part')))
    },
  )
  app.use(
    '*',
    bodyLimit({
      maxSize: 750000,
      onError: (c) => c.json({ error: 'Request too large for this preview.' }, 413),
    }),
  )
  app.post(uploads, async (c) => {
    const scope = await mediaScope(c)
    const input = z
      .strictObject({ name: z.string(), type: z.string(), size: z.number() })
      .safeParse(await c.req.json())
    check(input.success, 'Invalid file information.')
    checkMedia(input.data)
    return c.json(await gateway('asset:begin', { ...input.data, ...scope }))
  })
  app.delete(`${uploads}/:upload`, async (c) =>
    c.json(
      await gateway('asset:cancel', {
        ...(await mediaScope(c)),
        uploadId: c.req.param('upload'),
      }),
    ),
  )
  if (!selfHosted) mountMcpOAuth(app)
  app.get('/api/status', (c) => c.json(methods()))
  app.get('/api/me', async (c) => {
    if (!getCookie(c, cookieName) && c.req.query('optional') === '1') return c.json({ signIn: methods() })
    return c.json({ ...(await gateway('me', { person: await authenticated(c) })), deployment })
  })
  app.post('/api/logout', async (c) => {
    await signOut(c.req.raw)
    deleteCookie(c, cookieName, { path: '/' })
    return c.json({ ok: true })
  })
  app.post('/api/hosted/requests', async (c) => {
    await gateway('request', { email: address((await c.req.json<Record<string, any>>()).email) })
    return c.json({ ok: true }, 202)
  })
  app.post('/api/hosted/check-invite', async (c) => {
    const d = await c.req.json<Record<string, any>>()
    return c.json(await gateway('check', { purpose: d.purpose, invite: inviteHash(d.invite) }))
  })
  for (const route of ['auth/email/start', 'hosted/code', 'hosted/verify', 'auth/email/verify', 'join']) {
    app.post('/api/' + route, async (c) => {
      check(emailEnabled(), 'Email sign-in unavailable.', 503)
      const body = await c.req.json<Record<string, any>>()
      const email = address(body.email)
      const flow = route.startsWith('auth/') ? await mcpFlowKey(c, body.connect) : undefined
      const purpose = route.startsWith('auth/')
        ? flow
          ? 'signup'
          : 'login'
        : route === 'join'
          ? 'join'
          : route === 'hosted/verify'
            ? 'owner'
            : body.purpose
      check(flow || ['login', 'join', 'owner'].includes(purpose), 'Invalid invitation.')
      const invite = flow ?? (purpose === 'login' ? undefined : inviteHash(body.invite))
      const data = {
        purpose,
        email,
        invite,
        address: digest(email),
        binding: binding(purpose, email, invite),
      }
      if (route === 'auth/email/start' || route === 'hosted/code') {
        const code = randomInt(100000000).toString().padStart(8, '0')
        const accepted = await gateway('send', { ...data, hash: verifier(data.binding, code) })
        if (purpose === 'login') {
          if (accepted)
            waitUntil(deliver(email, code).catch(() => console.error('Sign-in code delivery failed')))
        } else {
          check(accepted, 'Wait a minute before requesting another code.', 429)
          await deliver(email, code)
        }
        return c.json({ ok: true })
      }
      check(typeof body.code === 'string' && /^\d{8}$/.test(body.code), invalid, 401)
      const proof = token()
      const verified = await gateway('verify', {
        ...data,
        name: flow ? email.split('@')[0].slice(0, 100) : body.name,
        hash: verifier(data.binding, body.code),
        proof: digest(proof),
      })
      check(verified, invalid, 401)
      return c.json(purpose === 'owner' ? { proof } : await signed(c, verified))
    })
  }
  app.post('/api/hosted/enroll', async (c) => {
    const invite = inviteHash(c.req.header('Authorization')?.match(/^Invite ([\w-]{43})$/)?.[1])
    const data = await c.req.formData()
    check(!data.has('file'), 'Archive import is unavailable in this preview.', 409)
    const email = address(data.get('email'))
    const result = await gateway('enroll', {
      purpose: 'owner',
      invite,
      email,
      address: digest(email),
      binding: binding('owner', email, invite),
      proof: digest(str(data.get('proof'), 'email verification', 128)),
      name: str(data.get('name'), 'name', 100),
      brand: str(data.get('brand'), 'brand', 100),
    })
    return c.json(await signed(c, result), 201)
  })
  app.get('/api/auth/connections', async (c) =>
    c.json({
      ...(await gateway('connections', { person: await authenticated(c) })),
      providers: configuredProviders(),
      emailEnabled: emailEnabled(),
    }),
  )
  app.delete('/api/auth/:provider', async (c) =>
    c.json(
      await gateway('unlink', {
        person: await authenticated(c),
        provider: c.req.param('provider'),
        enabled: configuredProviders(),
        emailEnabled: emailEnabled(),
      }),
    ),
  )
  app.post('/api/auth/:provider/start', async (c) => {
    const provider = c.req.param('provider') as Provider
    check(configuredProviders().includes(provider), 'Provider unavailable.', 404)
    const body = await c.req.json<Record<string, any>>()
    await mcpFlowKey(c, body.connect)
    // Keep navigation in the browser-bound ticket, never in provider state.
    // Agent consent and invitations have their own destinations.
    let destination: string | undefined
    if (body.returnBrandId !== undefined) {
      check(!body.connect && !body.invite && z.uuid().safeParse(body.returnBrandId).success, 'Invalid brand.')
      check(body.link === true, 'Invalid settings destination.')
      destination = '#/' + body.returnBrandId + '/settings'
    }
    const intent =
      body.link === true ? await session(c.req.raw) : body.invite ? { invite: inviteHash(body.invite) } : {}
    const browser = token(),
      state = token()
    const { url, verifier, nonce } = beginOAuth(provider, state)
    await gateway('oauth', {
      key: digest([provider, browser, state].join(':')),
      value: { ...intent, verifier, nonce, connect: body.connect, destination },
    })
    setCookie(c, cookieName + '_' + provider, browser, {
      path: '/api/auth/' + provider + '/callback',
      sameSite: 'Lax',
      secure: origin()!.startsWith('https:'),
      httpOnly: true,
      maxAge: 600,
    })
    return c.json({ url })
  })
  app.get('/api/auth/:provider/callback', async (c) => {
    const provider = c.req.param('provider') as Provider
    const browser = getCookie(c, cookieName + '_' + provider)
    const { state, code, error } = c.req.query()
    if (!configuredProviders().includes(provider) || !browser || !state)
      return c.redirect('/?authError=expired')
    const row = await gateway('consume', { key: digest([provider, browser, state].join(':')) })
    if (!row) return c.redirect('/?authError=expired')
    deleteCookie(c, cookieName + '_' + provider, { path: c.req.path })
    const destination = row.destination ?? ''
    const back = (error?: string) =>
      row.connect
        ? '/?connect=' + row.connect + (error ? '&authError=' + error : '') + '#signin'
        : (error ? '/?authError=' + error : '/') + destination
    if (error || !code) return c.redirect(back('cancelled'))
    try {
      const mcpFlow = await mcpFlowKey(c, row.connect)
      const identity = await exchange(provider, code, row.verifier, row.nonce)
      const result = await gateway('identity', {
        provider,
        subject: identity.subject,
        name: identity.name?.slice(0, 100) || 'Brand member',
        email: provider === 'google' && identity.email ? address(identity.email) : undefined,
        mcpFlow,
        invite: row.invite,
        person: row.person,
        link: row.link,
      })
      if (row.link) return c.redirect('/?linked=' + provider + destination)
      await signed(c, result)
      if (result.brand && !row.connect) return c.redirect('/#/' + result.brand.id + '/home')
      return c.redirect(back())
    } catch (e: any) {
      return c.redirect(
        back(
          { 404: 'unlinked', 409: 'conflict', 403: 'expired', 401: 'expired' }[e.status as number] ??
            'failed',
        ),
      )
    }
  })
  app.get('/api/brands/:id', async (c) =>
    c.json(await gateway('view', { person: await authenticated(c), brandId: c.req.param('id') })),
  )
  app.get('/api/brands/:id/assets/:asset/download', async (c) => {
    const key = c.req.query('ticket')
    check(key && /^[A-Za-z0-9_-]{43}$/.test(key), 'Invalid or expired file link.', 403)
    return readMedia(
      c.req.raw,
      { brandId: c.req.param('id'), downloadHash: digest(key) },
      c.req.param('asset'),
    )
  })
  app.get('/api/brands/:id/assets/:asset', async (c) =>
    readMedia(c.req.raw, await mediaScope(c), c.req.param('asset')),
  )
  app.get('/api/members/:id', async (c) => {
    const members = await gateway('members', { person: await authenticated(c), brandId: c.req.param('id') })
    return c.json({ members })
  })
  app.delete('/api/members/:id/:member', async (c) =>
    c.json(
      await gateway('removeMember', {
        person: await authenticated(c),
        brandId: c.req.param('id'),
        memberId: c.req.param('member'),
      }),
    ),
  )
  app.post('/api/invites', async (c) => {
    const { brandId, role } = await c.req.json<Record<string, any>>()
    const code = token()
    await gateway('invite', { person: await authenticated(c), brandId, role, hash: digest(code) })
    return c.json({ code })
  })
  app.post('/api/members/join', async (c) =>
    c.json(
      await gateway('join', {
        person: await authenticated(c),
        invite: inviteHash((await c.req.json<Record<string, any>>()).invite),
      }),
    ),
  )
  mountCloudMcp(app)
  app.post('/api/tools/:name', async (c) => {
    const args = await c.req.json<Record<string, any>>()
    const name = c.req.param('name')
    return c.json(
      await gateway('tool', {
        person: await authenticated(c),
        brandId: args.brandId,
        name,
        args,
        hash: digest(JSON.stringify([name, args])),
      }),
    )
  })
  app.notFound((c) => c.json({ error: 'This feature is unavailable in the Hosted preview.' }, 404))
  return app
}
