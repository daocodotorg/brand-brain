// Run with scripts/verify-signin.sh. The test runs inside the disposable app
// container against its real Hono HTTP listener. All other services are local.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { readFileSync } from 'node:fs'
import { createServer as httpsServer } from 'node:https'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer as tlsServer } from 'node:tls'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

const origin = 'https://brain.example.test'
const email = 'owner@example.test'
const cookieName = 'brain'
const providers = ['google', 'x']

async function listen(t, server, port) {
  await new Promise((ready, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', ready)
  })
  t.after(() => {
    server.close()
    server.closeAllConnections?.()
  })
}

// The only outbound URLs reached by the real adapters resolve to this fixture.
// Codes, browser state, the signing key and the SMTP message stay in memory.
async function fixtures(t) {
  assert.ok(process.env.PUBLIC_ORIGIN === origin && process.env.TEST_TLS_KEY && process.env.SETUP_TOKEN)
  assert.ok(process.env.SMTP_URL === 'smtps://127.0.0.1:1465')
  for (const host of ['oauth2.googleapis.com', 'www.googleapis.com', 'api.x.com']) {
    const addresses = await lookup(host, { all: true })
    assert.ok(addresses.length && addresses.every((a) => a.address === '127.0.0.1'))
  }
  const tls = { cert: readFileSync('/run/signin-test.crt'), key: process.env.TEST_TLS_KEY }
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const key = { ...(await exportJWK(publicKey)), kid: 'local', alg: 'RS256', use: 'sig' }
  const attempts = new Map()
  const bearer = randomUUID()
  let exchanges = 0
  const https = httpsServer(tls, async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const route = req.headers.host + req.url
    if (req.method === 'GET' && route === 'www.googleapis.com/oauth2/v3/certs')
      return send(200, { keys: [key] })
    if (
      req.method === 'GET' &&
      route === 'api.x.com/2/users/me' &&
      req.headers.authorization === 'Bearer ' + bearer
    )
      return send(200, { data: { id: '1900123456789012345', name: 'X Member' } })

    exchanges++
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = new URLSearchParams(raw)
    const code = body.get('code')
    const attempt = attempts.get(code)
    attempts.delete(code)
    if (
      !attempt ||
      req.method !== 'POST' ||
      body.get('grant_type') !== 'authorization_code' ||
      attempt.params.get('redirect_uri') !== body.get('redirect_uri') ||
      attempt.params.get('code_challenge') !==
        createHash('sha256')
          .update(body.get('code_verifier') ?? '')
          .digest('base64url')
    )
      return send(400, { error: 'invalid_grant' })

    if (
      attempt.provider === 'google' &&
      route === 'oauth2.googleapis.com/token' &&
      body.get('client_id') === 'google-test-client' &&
      body.get('client_secret') === 'google-test-secret'
    ) {
      const token = await new SignJWT({
        nonce: attempt.params.get('nonce'),
        email,
        email_verified: true,
        name: 'Google Member',
      })
        .setProtectedHeader({ alg: 'RS256', kid: key.kid })
        .setIssuedAt()
        .setExpirationTime('5m')
        .setIssuer('https://accounts.google.com')
        .setAudience('google-test-client')
        .setSubject('100234567891234567891')
        .sign(privateKey)
      return send(200, { id_token: token })
    }
    const basic = 'Basic ' + Buffer.from('x-test-client:x-test-secret').toString('base64')
    if (
      attempt.provider === 'x' &&
      route === 'api.x.com/2/oauth2/token' &&
      req.headers.authorization === basic
    )
      return send(200, { access_token: bearer, token_type: 'bearer' })
    send(401, { error: 'invalid_client' })
  })
  await listen(t, https, 443)

  const mail = { codes: [], recipients: [] }
  const smtp = tlsServer(tls, (socket) => {
    socket.write('220 local.test ESMTP\r\n')
    let data = false
    createInterface({ input: socket }).on('line', (line) => {
      if (data && line !== '.') {
        if (/^\d{8}$/.test(line)) mail.codes.push(line)
      } else if (line === 'DATA') {
        data = true
        socket.write('354 enter message\r\n')
      } else if (line === 'QUIT') {
        socket.end('221 bye\r\n')
      } else {
        data = false
        if (line.startsWith('RCPT TO:')) mail.recipients.push(line.slice(8))
        socket.write('250 ok\r\n')
      }
    })
  })
  await listen(t, smtp, 1465)
  return { attempts, mail, exchanges: () => exchanges }
}

async function request(
  path,
  { body, method = body ? 'POST' : 'GET', cookie, site = 'same-origin', expected = 200 } = {},
) {
  const headers = { Origin: origin, 'Sec-Fetch-Site': site }
  if (body) headers['Content-Type'] = 'application/json'
  if (cookie) headers.Cookie = cookie
  const res = await fetch('http://127.0.0.1:3000' + path, {
    method,
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
    redirect: 'manual',
  })
  // Avoid showing callback query strings, credentials or response bodies in diagnostics.
  assert.ok(
    [expected].flat().includes(res.status),
    method + ' ' + path.split('?')[0] + ' returned ' + res.status,
  )
  return res
}

function cookieOf(response, name, attributes) {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(name + '='))
  assert.ok(
    cookie && attributes.every((a) => cookie.split('; ').includes(a)),
    'Cookie missing required attributes',
  )
  return cookie.split(';')[0]
}

const session = (res) => cookieOf(res, cookieName, ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/'])
const me = async (cookie) => (await (await request('/api/me', { cookie })).json()).actor.id
const connections = async (cookie) => (await request('/api/auth/connections', { cookie })).json()

async function start(provider, body = {}, cookie) {
  const res = await request('/api/auth/' + provider + '/start', { body, cookie })
  const path = '/api/auth/' + provider + '/callback'
  const browser = cookieOf(res, cookieName + '_oauth_' + provider, [
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Path=' + path,
  ])
  const url = new URL((await res.json()).url)
  const params = url.searchParams
  const google = provider === 'google'
  assert.equal(
    url.origin + url.pathname,
    google ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://x.com/i/oauth2/authorize',
  )
  assert.equal(params.get('client_id'), provider + '-test-client')
  assert.equal(params.get('redirect_uri'), origin + path)
  assert.equal(params.get('scope'), google ? 'openid email profile' : 'tweet.read users.read')
  assert.equal(params.get('code_challenge_method'), 'S256')
  assert.ok(params.get('state') && params.get('code_challenge') && (!google || params.get('nonce')))
  assert.ok(!params.has('client_secret') && !params.has('code_verifier'))
  return { provider, path, params, browser }
}

// A cross-site return sends only the Lax browser cookie, never the Strict session.
async function callback(a, query, location, cookie = a.browser) {
  const path = a.path + '?' + new URLSearchParams(query)
  const res = await request(path, { cookie, site: 'cross-site', expected: [302, 303] })
  assert.ok(res.headers.get('location') === location, 'Expected callback redirect to ' + location)
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(res.headers.get('cache-control'), 'no-store')
  if (location !== '/') assert.ok(!res.headers.getSetCookie().some((c) => c.startsWith(cookieName + '=')))
  await res.body?.cancel()
  return res
}

test(
  'real HTTP server handles browser sign-in, local OAuth callbacks and TLS email',
  { timeout: 60000 },
  async (t) => {
    const fixture = await fixtures(t)
    const grant = (a, location) => {
      const code = randomUUID()
      fixture.attempts.set(code, a)
      return callback(a, { state: a.params.get('state'), code }, location)
    }
    const status = await (await request('/api/status')).json()
    assert.deepEqual([status.setup, status.providers, status.email], [true, providers, true])
    await request('/api/status', { site: 'cross-site', expected: 403 })
    for (const provider of providers) {
      const path = '/api/auth/' + provider + '/start'
      await request(path, { site: 'cross-site', body: {}, expected: 403 })
      await request(path, { body: { link: true }, expected: 401 })
      const a = await start(provider)
      const state = a.params.get('state')
      await callback(a, {}, '/?authError=expired')
      await callback(a, { state }, '/?authError=expired', '')
      await callback(a, { state: randomUUID() }, '/?authError=expired')
      await callback(a, { state, error: 'access_denied' }, '/?authError=cancelled')
      await callback(a, { state, code: randomUUID() }, '/?authError=expired')
    }
    assert.equal(fixture.exchanges(), 0)
    t.diagnostic('Verified cross-site restrictions, secure browser cookies, denied and replayed callbacks')

    const password = randomUUID()
    let owner
    const setupCode = { setupToken: process.env.SETUP_TOKEN }
    await request('/api/setup/verify', { body: { setupToken: 'wrong' }, expected: 403 })
    await request('/api/setup/verify', { body: setupCode, site: 'cross-site', expected: 403 })
    const verifiedSetup = await request('/api/setup/verify', { body: setupCode })
    assert.deepEqual(await verifiedSetup.json(), { ok: true })
    assert.equal(verifiedSetup.headers.getSetCookie().length, 0)
    assert.equal((await (await request('/api/status')).json()).setup, true)
    owner = session(
      await request('/api/setup', {
        body: {
          setupToken: process.env.SETUP_TOKEN,
          email,
          password,
          name: 'Local Owner',
          brand: 'Maple Studio',
        },
      }),
    )
    await request('/api/setup/verify', { body: setupCode, expected: 409 })
    const id = await me(owner)
    assert.equal((await (await request('/api/status')).json()).setup, false)
    // The Google profile has the same verified email as the local account.
    await grant(await start('google'), '/?authError=unlinked')
    assert.deepEqual((await connections(owner)).linked, [])
    await grant(await start('google', { link: true }, owner), '/?linked=google')
    const google = session(await grant(await start('google'), '/'))
    assert.equal(await me(google), id)
    assert.deepEqual((await connections(google)).linked, ['google'])

    const brandId = (await (await request('/api/me', { cookie: owner })).json()).brands[0].id
    const { code: invite } = await (
      await request('/api/invites', { cookie: owner, body: { brandId, role: 'viewer' } })
    ).json()
    const member = session(await grant(await start('x', { invite }), '/'))
    const account = await connections(member)
    assert.equal(account.email, null)
    assert.equal(account.password, false)
    assert.deepEqual(account.linked, ['x'])
    await request('/api/auth/x/start', { body: { invite }, expected: 403 })
    await request('/api/auth/x', { method: 'DELETE', cookie: member, expected: 409 })
    const x = session(await grant(await start('x'), '/'))
    assert.notEqual(await me(x), id)
    assert.equal(await me(x), await me(member))
    assert.equal((await (await request('/api/me', { cookie: x })).json()).brands[0].role, 'viewer')
    t.diagnostic(
      'Verified signed Google identity, explicit linking and one-time X invitation over local HTTPS',
    )

    await request('/api/auth/email/start', { body: { email } })
    const deadline = Date.now() + 8000
    while (!fixture.mail.codes.length) {
      assert.ok(Date.now() < deadline, 'Timed out waiting for local TLS SMTP delivery')
      await delay(25)
    }
    assert.equal(fixture.mail.codes.length, 1)
    assert.deepEqual(fixture.mail.recipients, ['<' + email + '>'])
    const proof = { email, code: fixture.mail.codes[0] }
    // SMTP acceptance precedes the asynchronous commit that activates this code.
    let verified
    do {
      assert.ok(Date.now() < deadline, 'Timed out waiting for email verification')
      await delay(25)
      verified = await request('/api/auth/email/verify', { body: proof, expected: [200, 401] })
    } while (!verified.ok)
    assert.equal(await me(session(verified)), id)
    await request('/api/auth/email/verify', { body: proof, expected: 401 })
    await request('/api/auth/google', { method: 'DELETE', cookie: owner })
    await grant(await start('google'), '/?authError=unlinked')
    const local = session(await request('/api/login', { body: { email, password } }))
    assert.equal(await me(local), id)
    assert.deepEqual((await connections(local)).linked, [])
    t.diagnostic('Verified single-use SMTP proof and password access after unlinking')
  },
)
