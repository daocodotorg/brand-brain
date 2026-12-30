import { sessionCookie } from './deployment'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { check, str } from '../domain/types'
import { sql, session, authenticate, credential, enrollment, token, digest, type Tx } from './db'
import { acceptInvitation, issueSession, setupBrand, reserveSetup } from './enroll'
import { configuredEmail } from './email'
import { beginOAuth, configuredProviders, finishOAuth, type Provider } from './oauth'

type Intent =
  | { kind: 'login' }
  | { kind: 'link'; person: string; sessionHash: string }
  | { kind: 'join'; invitation: string }
  | { kind: 'setup'; ownerHash: string; brand: string; goal?: string; profile?: string; source?: string }

async function authorizeStart(tx: Tx, req: Request, data: Record<string, unknown>): Promise<Intent> {
  if (data.link === true) {
    const p = await authenticate(tx, req, true)
    return { kind: 'link', person: p.id, sessionHash: credential(req).hash }
  }
  if ('setupToken' in data) {
    check(data.setupToken === enrollment, 'Invalid setup token', 403)
    check(!(await tx`select 1 from people limit 1`).length, 'Already initialized', 409)
    return {
      kind: 'setup',
      ownerHash: digest(enrollment),
      brand: str(data.brand, 'brand name', 100),
      goal: data.goal ? str(data.goal, 'goal') : undefined,
      profile: data.profile ? str(data.profile, 'profile') : undefined,
      source: data.source ? str(data.source, 'source') : undefined,
    }
  }
  if ('invite' in data) {
    const invitation = digest(str(data.invite, 'invitation code', 128))
    check(
      (await tx`select 1 from invitations where digest=${invitation} and expires>now()`).length,
      'Invitation is invalid or expired',
      403,
    )
    return { kind: 'join', invitation }
  }
  return { kind: 'login' }
}

// Never use a matching provider email as proof that a local account should be linked.
// A Google or X identity is identified only by the provider and its stable subject.
async function resolveIdentity(
  tx: Tx,
  provider: Provider,
  identity: Awaited<ReturnType<typeof finishOAuth>>,
  intent: Intent,
) {
  const subject = str(identity.subject, 'provider identifier', 512)
  const [existing] =
    await tx`select p.id,p.name from identities i join people p on i.person=p.id where i.provider=${provider} and i.subject=${subject} for share of i`
  if (intent.kind === 'link') {
    // The primary cookie is Strict. The short-lived Lax state cookie binds this callback
    // to its initiating browser. Sign-out or session revocation must invalidate the link.
    const [authorized] =
      await tx`select person from credentials where digest=${intent.sessionHash} and person=${intent.person} and agent is null and expires>now() for share`
    check(authorized, 'Session expired', 401)
    check(!existing || existing.id === intent.person, 'Provider already linked', 409)
    if (!existing)
      await tx`insert into identities(provider,subject,person) values (${provider},${subject},${intent.person})`
    return
  }
  if (intent.kind === 'setup') {
    check(intent.ownerHash === digest(enrollment), 'Setup expired', 403)
    await reserveSetup(tx)
  }
  let person = existing
  if (!person) {
    check(intent.kind !== 'login', 'Unlinked sign-in', 404)
    const id = crypto.randomUUID()
    const email =
      provider === 'google' && identity.email ? str(identity.email, 'email', 240).toLowerCase() : null
    const name = identity.name?.trim().slice(0, 100) || email?.split('@')[0].slice(0, 100) || 'Brand member'
    await tx`insert into people(id,name,email,password) values(${id},${name},${email},null)`
    await tx`insert into identities(provider,subject,person) values (${provider},${subject},${id})`
    person = { id, name }
  }
  const p = { id: String(person.id), name: String(person.name) }
  if (intent.kind === 'setup') await setupBrand(tx, p, intent)
  if (intent.kind === 'join') await acceptInvitation(tx, p, intent.invitation)
  return session(tx, p)
}

export function mountIdentity(app: Hono, adapter = { configuredProviders, beginOAuth, finishOAuth }) {
  function enabled(s: string): s is Provider {
    return adapter.configuredProviders().some((p) => p === s)
  }
  app.get('/api/auth/connections', async (c) =>
    c.json(
      await sql.begin(async (tx) => {
        const p = await authenticate(tx, c.req.raw, true)
        const [account] = await tx`select email,password is not null as password from people where id=${p.id}`
        const links = await tx`select provider from identities where person=${p.id} order by provider`
        return {
          providers: adapter.configuredProviders(),
          linked: links.map((x) => x.provider),
          email: account.email,
          password: account.password,
          emailEnabled: configuredEmail(),
        }
      }),
    ),
  )
  app.delete('/api/auth/:provider', async (c) => {
    const provider = c.req.param('provider')
    check(['google', 'x'].includes(provider), 'Unknown provider', 404)
    await sql.begin(async (tx) => {
      const p = await authenticate(tx, c.req.raw, true)
      const [account] = await tx`select password is not null as local from people where id=${p.id} for update`
      const linked = await tx`select provider from identities where person=${p.id}`
      check(
        account.local || linked.some((r) => r.provider !== provider && enabled(r.provider)),
        'Keep at least one other sign-in method connected.',
        409,
      )
      await tx`delete from identities where person=${p.id} and provider=${provider}`
    })
    return c.json({ ok: true })
  })
  app.post(
    '/api/auth/:provider/start',
    bodyLimit({
      maxSize: 32 * 1024,
      onError: (c) => c.json({ error: 'Shorten the introduction and try again.' }, 413),
    }),
    async (c) => {
      const provider = c.req.param('provider')
      check(enabled(provider), 'This sign-in method is unavailable.', 404)
      const data = await c.req.json<Record<string, unknown>>()
      check(data && typeof data === 'object' && !Array.isArray(data), 'Invalid sign-in request')
      const state = token(),
        browser = token()
      const { url, verifier, nonce } = adapter.beginOAuth(provider, state)
      await sql.begin(async (tx) => {
        const intent = await authorizeStart(tx, c.req.raw, data)
        await tx`delete from signins where expires<=now()`
        const [{ n }] = await tx`select count(*)::int as n from signins`
        check(n < 2000, 'Too many pending sign-ins. Try again later.', 429)
        await tx`insert into signins values(${digest(state)},${provider},${digest(browser)},${verifier},${nonce},${tx.json(intent)},now()+interval '10 minutes')`
      })
      setCookie(c, sessionCookie + '_oauth_' + provider, browser, {
        path: '/api/auth/' + provider + '/callback',
        sameSite: 'Lax',
        httpOnly: true,
        secure: (process.env.PUBLIC_ORIGIN || c.req.url).startsWith('https:'),
        maxAge: 600,
      })
      return c.json({ url })
    },
  )
  app.get('/api/auth/:provider/callback', async (c) => {
    const provider = c.req.param('provider')
    const state = c.req.query('state'),
      code = c.req.query('code')
    const browser = getCookie(c, sessionCookie + '_oauth_' + provider)
    if (!enabled(provider) || !state || !browser) return c.redirect('/?authError=expired')
    // Consume once, before talking to the provider. Do not hold a DB lock across a network call.
    const [row] =
      await sql`delete from signins where state=${digest(state)} and browser=${digest(browser)} and provider=${provider} and expires>now() returning intent,verifier,nonce`
    if (!row) return c.redirect('/?authError=expired')
    deleteCookie(c, sessionCookie + '_oauth_' + provider, { path: '/api/auth/' + provider + '/callback' })
    if (!code || c.req.query('error')) return c.redirect('/?authError=cancelled')
    try {
      const identity = await adapter.finishOAuth(provider, code, row.verifier, row.nonce)
      const raw = await sql.begin((tx) => resolveIdentity(tx, provider, identity, row.intent))
      if (raw) issueSession(c, raw)
      return c.redirect(raw ? '/' : '/?linked=' + provider)
    } catch (e: any) {
      const reason =
        e.code === '23505' || e.status === 409
          ? 'conflict'
          : e.status === 404
            ? 'unlinked'
            : [401, 403].includes(e.status)
              ? 'expired'
              : 'failed'
      return c.redirect('/?authError=' + reason)
    }
  })
}
