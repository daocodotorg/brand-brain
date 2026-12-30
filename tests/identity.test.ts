import assert from 'node:assert/strict'
import { readBrand } from '../src/server/brandStore'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Hono } from 'hono'

type Provider = 'google' | 'x'
type Identity = { subject: string; email?: string; name?: string }
type Attempt = { state: string; cookie: string }

const origin = 'https://brain.example'
const setupToken = 'disposable-test-token'
const password = 'temporary local password'

// Providers are mocked. Opt in with BRAIN_RECOVERY_TEST=1; the database is always a disposable container.
test(
  'OAuth sign-in against a disposable database',
  { skip: process.env.BRAIN_RECOVERY_TEST !== '1' },
  async (t) => {
    const databasePassword = randomBytes(32).toString('hex')
    const docker = (...args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, POSTGRES_PASSWORD: databasePassword },
      }).trim()
    const container = docker(
      'run',
      '-d',
      '--rm',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-p',
      '127.0.0.1::5432',
      '-e',
      'POSTGRES_PASSWORD',
      'postgres:17-alpine',
    )
    t.after(() => {
      docker('rm', '-f', container)
    })
    docker('exec', container, 'sh', '-ec', 'until pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done')
    const port = docker('port', container, '5432/tcp').match(/^127\.0\.0\.1:(\d+)$/)?.[1]
    assert.ok(port)

    // An operator's mail settings must not add an access method or send anything.
    for (const key of Object.keys(process.env)) if (/SMTP|MAIL/i.test(key)) delete process.env[key]
    process.env.DATABASE_URL = `postgres://postgres:${databasePassword}@127.0.0.1:${port}/postgres`
    process.env.SETUP_TOKEN = setupToken
    process.env.PUBLIC_ORIGIN = origin
    const { sql, init, createPerson, session, digest, empty, insert, token } =
      await import('../src/server/db')
    t.after(() => sql.end())
    // Guards the truncation below.
    assert.deepEqual(sql.options.host, ['127.0.0.1'])
    assert.deepEqual(sql.options.port, [Number(port)])
    await init()
    const { mountIdentity } = await import('../src/server/identity')

    const identities = new Map<string, Identity>()
    const begun = new Map<string, { provider: Provider; verifier: string; nonce: string }>()
    const exchanges: { provider: Provider; code: string; verifier: string; nonce: string }[] = []
    const adapter = {
      configuredProviders: (): Provider[] => ['google', 'x'],
      beginOAuth(provider: Provider, state: string) {
        const secrets = { verifier: randomUUID(), nonce: randomUUID() }
        begun.set(state, { provider, ...secrets })
        return { url: `https://provider.invalid/${provider}?state=${encodeURIComponent(state)}`, ...secrets }
      },
      async finishOAuth(provider: Provider, code: string, verifier: string, nonce: string) {
        exchanges.push({ provider, code, verifier, nonce })
        const identity = identities.get(code)
        if (!identity) throw Object.assign(new Error('Sign-in failed.'), { status: 400 })
        return identity
      },
    }
    function mount(overrides: Partial<typeof adapter> = {}) {
      const app = new Hono()
      app.onError((e: any, c) => {
        const status = Number(e.status) || (e.code === '23505' ? 409 : 500)
        return c.json({ error: e.message }, status as any)
      })
      mountIdentity(app, { ...adapter, ...overrides })
      return app
    }
    const app = mount()

    const identity = (fields: Partial<Identity> = {}): Identity => ({ subject: randomUUID(), ...fields })
    const brainCookie = (r: Response) =>
      r.headers.getSetCookie().find((cookie) => /^brain=[^;]+/.test(cookie))
    const isRedirect = (r: Response) => r.status === 302 || r.status === 303
    const succeeded = (r: Response) => isRedirect(r) && r.headers.get('location') === '/'

    const post = (provider: string, body: object, headers: Record<string, string> = {}, target = app) =>
      target.request(`${origin}/api/auth/${provider}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin, ...headers },
        body: JSON.stringify(body),
      })
    async function attempt(response: Response): Promise<Attempt> {
      assert.equal(response.status, 200, await response.clone().text())
      const body = await response.json()
      assert.deepEqual(Object.keys(body), ['url'])
      const state = new URL(body.url).searchParams.get('state')
      assert.ok(state && begun.has(state))
      const cookies = response.headers.getSetCookie()
      assert.ok(cookies.length, 'start must bind the attempt to this browser')
      for (const cookie of cookies) {
        assert.match(cookie, /; HttpOnly/i)
        assert.match(cookie, /; Secure/i)
        // The callback is a cross-site navigation, so a Strict cookie would never arrive.
        assert.match(cookie, /; SameSite=Lax/i)
      }
      return { state, cookie: cookies.map((cookie) => cookie.split(';')[0]).join('; ') }
    }
    const start = async (provider: Provider, body: object, cookie?: string) =>
      attempt(await post(provider, body, cookie ? { Cookie: cookie } : {}))
    // Like a browser, sends only the callback cookie: the brain cookie is SameSite=Strict.
    function callback(provider: Provider, a: Partial<Attempt>, who?: Identity, code: string = randomUUID()) {
      if (who) identities.set(code, who)
      const query = new URLSearchParams({ code, ...(a.state ? { state: a.state } : {}) })
      return app.request(`${origin}/api/auth/${provider}/callback?${query}`, {
        headers: a.cookie ? { Cookie: a.cookie } : {},
      })
    }
    const flow = async (provider: Provider, body: object, who: Identity, cookie?: string) =>
      callback(provider, await start(provider, body, cookie), who)

    function denied(r: Response) {
      assert.ok(isRedirect(r), `expected a redirect, got ${r.status}`)
      assert.match(r.headers.get('location') ?? '', /^\/\?authError=./)
      assert.equal(brainCookie(r), undefined, 'a failed sign-in must not create a session')
    }
    // The contract allows bad input to be refused at either step.
    async function refused(provider: Provider, body: object, who: Identity) {
      const response = await post(provider, body)
      if (response.ok) return denied(await callback(provider, await attempt(response), who))
      assert.ok(response.status >= 400 && response.status < 500, `unexpected ${response.status}`)
    }
    async function signedIn(r: Response) {
      assert.ok(succeeded(r), `${r.status} ${r.headers.get('location')}`)
      const header = brainCookie(r)
      assert.ok(header, 'expected a session cookie')
      for (const attribute of [/; HttpOnly/i, /; Secure/i, /; SameSite=Strict/i, /; Path=\/(;|$)/i])
        assert.match(header, attribute)
      const cookie = header.split(';')[0]
      const [row] = await sql`
        select person, agent from credentials
        where digest=${digest(cookie.slice('brain='.length))} and expires>now()`
      assert.ok(row)
      assert.equal(row.agent, null)
      return { id: row.person as string, cookie }
    }

    const connections = (headers: Record<string, string>) =>
      app.request(`${origin}/api/auth/connections`, { headers })
    async function account(cookie: string) {
      const response = await connections({ Cookie: cookie })
      assert.equal(response.status, 200, await response.clone().text())
      const body = await response.json()
      return { ...body, linked: [...body.linked].sort() }
    }
    const unlink = (provider: Provider, cookie: string) =>
      app.request(`${origin}/api/auth/${provider}`, {
        method: 'DELETE',
        headers: { Cookie: cookie, Origin: origin },
      })
    async function link(provider: Provider, who: Identity, cookie: string) {
      const response = await flow(provider, { link: true }, who, cookie)
      assert.ok(isRedirect(response), `unexpected ${response.status}`)
      assert.equal(response.headers.get('location'), '/?linked=' + provider)
      return response
    }

    const count = async () => (await sql`select count(*)::int as n from people`)[0].n as number
    const reset = () => sql`truncate people, brands, signins cascade`
    async function addPerson(name: string, email: string) {
      return sql.begin(async (tx) => {
        const person = await createPerson(tx, { name, email, password })
        return { ...person, email, cookie: 'brain=' + (await session(tx, person)) }
      })
    }
    async function seed() {
      await reset()
      const owner = await addPerson('Owner', 'owner@example.com')
      const brand = await sql.begin((tx) => insert(tx, owner.id, empty('Practice brand')))
      return { owner, brand }
    }
    async function invitation(brand: string, role = 'editor') {
      const code = token()
      await sql`
        insert into invitations (digest, brand, role, expires)
        values (${digest(code)}, ${brand}, ${role}, now() + interval '1 hour')`
      return code
    }

    await t.test('setup creates the first owner, brand and introduction', async () => {
      await reset()
      const who = identity({ email: 'first@example.com', name: 'First Owner' })
      const response = await flow(
        'google',
        {
          setupToken,
          brand: 'New brand',
          goal: 'Open the studio',
          profile: 'A small studio.',
          source: 'Kickoff notes',
        },
        who,
      )
      const person = await signedIn(response)
      const people = await sql`select id, name, email from people`
      assert.deepEqual([...people], [{ id: person.id, name: 'First Owner', email: 'first@example.com' }])
      const rows = await sql`
        select a.role, b.id from access a join brands b on b.id=a.brand where a.person=${person.id}`
      assert.equal(rows.length, 1)
      assert.equal(rows[0].role, 'owner')
      const state = await sql.begin((tx) => readBrand(tx, rows[0].id))
      assert.ok(state)
      assert.equal(state.name, 'New brand')
      const record = (section: string) => state.entries.find((e) => e.section === section)
      assert.equal(record('profile')?.body, 'A small studio.')
      assert.equal(record('profile')?.source, 'Kickoff notes')
      assert.equal(record('goals')?.body, 'Open the studio')

      const { emailEnabled, ...rest } = await account(person.cookie)
      assert.equal(typeof emailEnabled, 'boolean')
      assert.deepEqual(
        { ...rest, providers: [...rest.providers].sort() },
        { linked: ['google'], providers: ['google', 'x'], password: false, email: 'first@example.com' },
      )

      // The linked subject, not the email address, identifies a returning person.
      const again = await signedIn(
        await flow('google', {}, { ...who, email: 'changed@example.com', name: 'Changed' }),
      )
      assert.equal(again.id, person.id)
      assert.equal(await count(), 1)
    })

    await t.test('setup requires the token and an uninitialized installation', async () => {
      await reset()
      await refused('google', { setupToken: 'wrong', brand: 'Brand' }, identity({ name: 'Intruder' }))
      await refused('google', { brand: 'Brand' }, identity({ name: 'Intruder' }))
      denied(await flow('google', {}, identity({ email: 'nobody@example.com', name: 'Nobody' })))
      assert.equal(await count(), 0)
      assert.equal((await sql`select 1 from brands`).length, 0)

      await seed()
      await refused('x', { setupToken, brand: 'Second' }, identity({ name: 'Late' }))
      assert.equal(await count(), 1)
      assert.equal((await sql`select 1 from brands`).length, 1)
    })

    await t.test('concurrent setup callbacks create exactly one owner', async () => {
      await reset()
      const a = await start('google', { setupToken, brand: 'A' })
      const b = await start('x', { setupToken, brand: 'B' })
      const responses = await Promise.all([
        callback('google', a, identity({ email: 'a@example.com', name: 'A' })),
        callback('x', b, identity({ name: 'B' })),
      ])
      assert.equal(responses.filter(succeeded).length, 1)
      denied(responses.find((r) => !succeeded(r))!)
      assert.equal(await count(), 1)
      assert.equal((await sql`select 1 from brands`).length, 1)
    })

    await t.test('callbacks need the state and cookie of the same attempt and provider', async () => {
      const { owner } = await seed()
      const who = identity({ name: 'Owner' })
      await link('google', who, owner.cookie)
      const before = exchanges.length

      denied(await callback('google', { state: (await start('google', {})).state }, who))
      denied(await callback('google', { cookie: (await start('google', {})).cookie }, who))
      denied(await callback('google', { ...(await start('google', {})), state: token() }, who))
      // Login CSRF: an attacker's state delivered to a browser with its own attempt.
      const [attacker, victim] = [await start('google', {}), await start('google', {})]
      denied(await callback('google', { state: attacker.state, cookie: victim.cookie }, who))
      denied(await callback('x', await start('google', {}), who))
      assert.equal(exchanges.length, before, 'codes must not be exchanged before the state is verified')

      const valid = await start('google', {})
      assert.equal((await signedIn(await callback('google', valid, who, 'good-code'))).id, owner.id)
      const { provider, verifier, nonce } = begun.get(valid.state)!
      assert.deepEqual(exchanges.at(-1), { provider, code: 'good-code', verifier, nonce })
    })

    await t.test('a callback is single use, including under concurrency', async () => {
      const { owner } = await seed()
      const who = identity()
      await link('google', who, owner.cookie)

      const once = await start('google', {})
      await signedIn(await callback('google', once, who))
      let before = exchanges.length
      denied(await callback('google', once, who))
      assert.equal(exchanges.length, before)

      const raced = await start('google', {})
      before = exchanges.length
      const responses = await Promise.all([callback('google', raced, who), callback('google', raced, who)])
      assert.equal(responses.filter(succeeded).length, 1)
      denied(responses.find((r) => !succeeded(r))!)
      assert.equal(exchanges.length, before + 1)
    })

    await t.test('an expired attempt is refused before the code is exchanged', async () => {
      const { owner } = await seed()
      const who = identity()
      await link('google', who, owner.cookie)
      const stale = await start('google', {})
      const before = exchanges.length
      const expired = await sql`update signins set expires=now() - interval '1 second'`
      assert.ok(expired.count > 0)
      denied(await callback('google', stale, who))
      assert.equal(exchanges.length, before)
    })

    await t.test('provider failures and cancellation return to the app without a session', async () => {
      await seed()
      denied(await callback('google', await start('google', {})))
      const cancelled = await start('google', {})
      const before = exchanges.length
      denied(
        await app.request(
          `${origin}/api/auth/google/callback?error=access_denied&state=${encodeURIComponent(cancelled.state)}`,
          { headers: { Cookie: cancelled.cookie } },
        ),
      )
      assert.equal(exchanges.length, before)
    })

    await t.test('a matching email address never signs in or links an existing person', async () => {
      const { owner, brand } = await seed()
      const who = identity({ email: 'OWNER@example.com', name: 'Impostor' })
      denied(await flow('google', {}, who))
      // Being signed in is not consent to link.
      denied(await flow('google', {}, who, owner.cookie))
      assert.equal(await count(), 1)
      assert.deepEqual((await account(owner.cookie)).linked, [])

      // Joining may fail or create a separate person. It must not become the existing one.
      const response = await flow('google', { invite: await invitation(brand.id) }, who)
      if (succeeded(response)) assert.notEqual((await signedIn(response)).id, owner.id)
      else denied(response)
      assert.deepEqual((await account(owner.cookie)).linked, [])
      const [access] = await sql`select role from access where person=${owner.id} and brand=${brand.id}`
      assert.equal(access.role, 'owner')
    })

    await t.test('linking keeps the session and enables later sign-in', async () => {
      const { owner } = await seed()
      const google = identity({ email: 'other-address@example.com', name: 'Other name' })
      const response = await link('google', google, owner.cookie)
      assert.equal(brainCookie(response), undefined)
      const { linked, password: hasPassword, email } = await account(owner.cookie)
      assert.deepEqual(
        { linked, hasPassword, email },
        { linked: ['google'], hasPassword: true, email: owner.email },
      )
      assert.equal((await signedIn(await flow('google', {}, google))).id, owner.id)
      // Subjects are only unique within a provider.
      denied(await flow('x', {}, google))

      // A second account at the same provider must not silently replace the first.
      const second = identity()
      denied(await flow('google', { link: true }, second, owner.cookie))
      denied(await flow('google', {}, second))
      assert.equal((await signedIn(await flow('google', {}, google))).id, owner.id)

      await link('x', identity(), owner.cookie)
      assert.deepEqual((await account(owner.cookie)).linked, ['google', 'x'])
      assert.equal(await count(), 1)
    })

    await t.test('linking requires a live human session', async () => {
      const { owner } = await seed()
      const agent = 'dbb_' + token()
      await sql`
        insert into credentials (digest, person, agent, name, expires)
        values (${digest(agent)}, ${owner.id}, ${randomUUID()}, 'Agent', now() + interval '1 day')`
      for (const headers of [{}, { Cookie: 'brain=' + token() }, { Authorization: 'Bearer ' + agent }]) {
        const response = await post('google', { link: true }, headers as Record<string, string>)
        assert.ok([401, 403].includes(response.status), `unexpected ${response.status}`)
      }

      // Account recovery revokes sessions, so an unfinished link must not outlive them.
      const pending = await start('google', { link: true }, owner.cookie)
      await sql`delete from credentials where person=${owner.id} and agent is null`
      const who = identity()
      denied(await callback('google', pending, who))
      denied(await flow('google', {}, who))
    })

    await t.test('an identity linked to one person cannot be taken by another', async () => {
      const { owner } = await seed()
      const other = await addPerson('Other', 'other@example.com')
      const who = identity()
      await link('google', who, owner.cookie)
      denied(await flow('google', { link: true }, who, other.cookie))
      assert.deepEqual((await account(other.cookie)).linked, [])
      assert.equal((await signedIn(await flow('google', {}, who))).id, owner.id)
    })

    await t.test('an invitation admits one new person with its role, without needing an email', async () => {
      const { brand } = await seed()
      const invite = await invitation(brand.id, 'viewer')
      // A failed exchange must not use up the invitation.
      denied(await callback('x', await start('x', { invite })))
      const who = identity({ name: 'X Person' })
      const person = await signedIn(await flow('x', { invite }, who))
      const access = await sql`select brand, role from access where person=${person.id}`
      assert.deepEqual([...access], [{ brand: brand.id, role: 'viewer' }])
      const { linked, email, password: hasPassword } = await account(person.cookie)
      assert.deepEqual({ linked, email, hasPassword }, { linked: ['x'], email: null, hasPassword: false })
      const state = await sql.begin((tx) => readBrand(tx, brand.id))
      assert.ok(state)
      assert.ok(JSON.stringify(state.events).includes('member.invitation_accepted'))
      assert.equal((await signedIn(await flow('x', {}, who))).id, person.id)

      await refused('x', { invite }, identity({ name: 'Reuse' }))
      assert.equal(await count(), 2)
      // Several people may lack an email address, and providers may omit the name as well.
      const second = await signedIn(await flow('x', { invite: await invitation(brand.id) }, identity()))
      assert.equal((await account(second.cookie)).email, null)
      assert.equal(await count(), 3)
    })

    await t.test('unknown invitations and ones that expire mid-flow are refused', async () => {
      const { brand } = await seed()
      await refused('google', { invite: token() }, identity({ email: 'a@example.com', name: 'A' }))
      const invite = await invitation(brand.id)
      const pending = await start('google', { invite })
      await sql`update invitations set expires=now() - interval '1 second' where digest=${digest(invite)}`
      denied(await callback('google', pending, identity({ email: 'b@example.com', name: 'B' })))
      assert.equal(await count(), 1)
    })

    await t.test('connections are available to people only', async () => {
      const { owner } = await seed()
      const agent = 'dbb_' + token()
      await sql`
        insert into credentials (digest, person, agent, name, expires)
        values (${digest(agent)}, ${owner.id}, ${randomUUID()}, 'Agent', now() + interval '1 day')`
      assert.equal((await connections({})).status, 401)
      assert.equal((await connections({ Authorization: 'Bearer ' + agent })).status, 403)
      const response = await app.request(`${origin}/api/auth/google`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + agent },
      })
      assert.equal(response.status, 403)
    })

    await t.test('unlinking always leaves one way to sign in', async () => {
      const { owner, brand } = await seed()
      const google = identity()
      await link('google', google, owner.cookie)
      assert.ok((await unlink('google', owner.cookie)).ok, 'a password remains')
      assert.deepEqual((await account(owner.cookie)).linked, [])
      denied(await flow('google', {}, google))

      const who = identity({ name: 'X Person' })
      const person = await signedIn(await flow('x', { invite: await invitation(brand.id) }, who))
      const only = await unlink('x', person.cookie)
      assert.ok(only.status >= 400 && only.status < 500, `unexpected ${only.status}`)
      assert.deepEqual((await account(person.cookie)).linked, ['x'])
      assert.equal((await signedIn(await flow('x', {}, who))).id, person.id)

      await link('google', identity(), person.cookie)
      const responses = await Promise.all([unlink('google', person.cookie), unlink('x', person.cookie)])
      assert.equal(responses.filter((r) => r.ok).length, 1)
      assert.equal((await account(person.cookie)).linked.length, 1)
    })

    await t.test('unconfigured and unknown providers cannot start', async () => {
      const { owner } = await seed()
      const limited = mount({ configuredProviders: () => ['google'] })
      const before = begun.size
      for (const provider of ['x', 'github']) {
        const response = await post(provider, {}, {}, limited)
        assert.ok(response.status >= 400 && response.status < 500, `unexpected ${response.status}`)
      }
      assert.equal(begun.size, before)
      const response = await limited.request(`${origin}/api/auth/connections`, {
        headers: { Cookie: owner.cookie },
      })
      assert.deepEqual((await response.json()).providers, ['google'])
    })
  },
)
