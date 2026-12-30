import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose'
import { beginOAuth, configuredProviders, finishOAuth } from '../src/server/oauth'

const origin = 'https://brain.example.test'
const settings = {
  PUBLIC_ORIGIN: origin,
  GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-google-secret',
  X_CLIENT_ID: 'test-x-id',
  X_CLIENT_SECRET: 'test-x-secret',
}
const failure = { message: 'Sign-in failed. Please try again.', status: 400 }

function configure(t: TestContext, respond?: (req: Request) => Response | Promise<Response>) {
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init: RequestInit) => {
    assert.ok(respond, 'No network access expected')
    return Promise.resolve(respond(new Request(input, init)))
  })
}

test('provider discovery requires complete credentials and a trusted callback origin', (t) => {
  configure(t)
  assert.deepEqual(configuredProviders(), ['google', 'x'])
  delete process.env.X_CLIENT_SECRET
  assert.deepEqual(configuredProviders(), ['google'])
  assert.throws(() => beginOAuth('x', 'state'), /unavailable/)
  process.env.X_CLIENT_SECRET = settings.X_CLIENT_SECRET
  process.env.GOOGLE_CLIENT_ID = ' '
  assert.deepEqual(configuredProviders(), ['x'])
  for (const invalid of ['', 'http://example.test', origin + '/path', 'https://person@brain.example.test']) {
    process.env.PUBLIC_ORIGIN = invalid
    assert.deepEqual(configuredProviders(), [])
  }
  process.env.PUBLIC_ORIGIN = 'http://127.0.0.1:3489'
  assert.deepEqual(configuredProviders(), ['x'])
})

test('authorization binds fresh S256 challenges, state, exact callback paths and minimal scopes', (t) => {
  configure(t)
  for (const provider of ['google', 'x'] as const) {
    const state = 'state+encoded&safe'
    const first = beginOAuth(provider, state)
    const second = beginOAuth(provider, state)
    const url = new URL(first.url)
    const google = provider === 'google'
    assert.equal(
      url.origin + url.pathname,
      google ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://x.com/i/oauth2/authorize',
    )
    const params = url.searchParams
    assert.equal(params.get('state'), state)
    assert.equal(params.get('response_type'), 'code')
    assert.equal(params.get('client_id'), google ? settings.GOOGLE_CLIENT_ID : settings.X_CLIENT_ID)
    assert.equal(params.get('redirect_uri'), origin + '/api/auth/' + provider + '/callback')
    assert.equal(params.get('scope'), google ? 'openid email profile' : 'tweet.read users.read')
    assert.equal(params.get('code_challenge_method'), 'S256')
    assert.equal(
      params.get('code_challenge'),
      createHash('sha256').update(first.verifier).digest('base64url'),
    )
    assert.match(first.verifier, /^[A-Za-z0-9_-]{43,128}$/)
    assert.notEqual(first.verifier, second.verifier)
    assert.notEqual(first.nonce, second.nonce)
    assert.equal(params.get('nonce'), google ? first.nonce : null)
    assert.ok(!first.url.includes(first.verifier) && !params.has('client_secret'))
  }
})

test('Google verifies a locally signed ID token against JWKS before trusting identity claims', async (t) => {
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const other = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'fixture', alg: 'RS256', use: 'sig' }
  let token = ''
  const requests: Request[] = []
  configure(t, (req) => {
    requests.push(req)
    if (req.url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] })
    if (req.url === 'https://oauth2.googleapis.com/token') return Response.json({ id_token: token })
    throw Error('Unexpected request')
  })
  const { verifier, nonce } = beginOAuth('google', 'test-state')
  const now = Math.floor(Date.now() / 1000)
  const claims: JWTPayload = {
    iss: 'https://accounts.google.com',
    aud: settings.GOOGLE_CLIENT_ID,
    azp: settings.GOOGLE_CLIENT_ID,
    sub: '100234567891234567891',
    nonce,
    iat: now,
    exp: now + 600,
    email: 'owner@example.test',
    email_verified: true,
    name: 'Test Owner',
  }
  async function finish(changes: JWTPayload = {}, key = privateKey) {
    token = await new SignJWT({ ...claims, ...changes })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
      .sign(key)
    return finishOAuth('google', 'code+&with=escapes', verifier, nonce)
  }
  assert.deepEqual(await finish(), { subject: claims.sub, email: claims.email, name: claims.name })
  assert.equal(requests.length, 2)
  const [exchange, keys] = requests
  assert.equal(exchange.redirect, 'error')
  assert.equal(exchange.method, 'POST')
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await exchange.text())), {
    code: 'code+&with=escapes',
    grant_type: 'authorization_code',
    client_id: settings.GOOGLE_CLIENT_ID,
    client_secret: settings.GOOGLE_CLIENT_SECRET,
    redirect_uri: origin + '/api/auth/google/callback',
    code_verifier: verifier,
  })
  assert.equal(keys.headers.has('authorization'), false)
  for (const email_verified of [false, 'true', undefined]) {
    assert.deepEqual(await finish({ iss: 'accounts.google.com', email_verified }), {
      subject: claims.sub,
      name: claims.name,
    })
  }
  for (const invalid of [
    { iss: 'https://another.example.test' },
    { aud: 'wrong-client' },
    { aud: [settings.GOOGLE_CLIENT_ID, 'other-client'] },
    { azp: 'wrong-client' },
    { exp: now - 60 },
    { exp: undefined },
    { iat: now + 300 },
    { sub: '' },
    { nonce: 'different' },
    { nonce: undefined },
  ]) {
    await assert.rejects(finish(invalid), failure)
  }
  await assert.rejects(finish({}, other.privateKey), failure)
})

test('X uses confidential client authentication and preserves the exact ID without assuming email', async (t) => {
  const requests: Request[] = []
  let id: unknown = '1812345678901234567'
  configure(t, (req) => {
    requests.push(req)
    if (req.url === 'https://api.x.com/2/oauth2/token') return Response.json({ access_token: 'test-token' })
    if (req.url === 'https://api.x.com/2/users/me')
      return Response.json({
        data: {
          id,
          name: 'Example',
          username: 'changeable',
          verified: true,
          email: 'ignored@example.test',
        },
      })
    throw Error('Unexpected request')
  })
  const { verifier, nonce } = beginOAuth('x', 'test-state')
  const finish = () => finishOAuth('x', 'code', verifier, nonce)
  assert.deepEqual(await finish(), { subject: id, name: 'Example' })
  assert.equal(requests.length, 2)
  const [exchange, me] = requests
  assert.equal(exchange.method, 'POST')
  assert.equal(
    exchange.headers.get('authorization'),
    'Basic ' + Buffer.from('test-x-id:test-x-secret').toString('base64'),
  )
  assert.deepEqual(Object.fromEntries(new URLSearchParams(await exchange.text())), {
    code: 'code',
    grant_type: 'authorization_code',
    redirect_uri: origin + '/api/auth/x/callback',
    code_verifier: verifier,
  })
  assert.equal(me.method, 'GET')
  assert.equal(me.redirect, 'error')
  assert.equal(me.headers.get('authorization'), 'Bearer test-token')
  for (id of [undefined, 'username', 123456789]) await assert.rejects(finish(), failure)
})

test('provider failures do not expose token responses, authorization codes or credentials', async (t) => {
  configure(t, (req) => {
    if (req.url.includes('google')) throw Error('Sensitive network failure')
    return Response.json({ error_description: 'Sensitive provider details' }, { status: 401 })
  })
  for (const provider of ['google', 'x'] as const) {
    const { verifier, nonce } = beginOAuth(provider, 'state')
    await assert.rejects(finishOAuth(provider, 'sensitive-code', verifier, nonce), failure)
  }
})
