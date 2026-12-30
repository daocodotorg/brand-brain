import { createHash, randomBytes } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { check } from '../domain/types.js'

export type Provider = 'google' | 'x'
type Identity = { subject: string; email?: string; name?: string }

const providers: Provider[] = ['google', 'x']
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))

function configuration(provider: Provider) {
  if (!providers.includes(provider)) return
  const origin = URL.parse(process.env.PUBLIC_ORIGIN ?? '')
  if (
    !origin ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    return
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  if (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:')) return
  const prefix = provider.toUpperCase()
  const clientId = process.env[prefix + '_CLIENT_ID']?.trim()
  const secret = process.env[prefix + '_CLIENT_SECRET']?.trim()
  if (!clientId || !secret) return
  const redirect = origin.origin + '/api/auth/' + provider + '/callback'
  return { clientId, secret, redirect }
}

export function configuredProviders(): Provider[] {
  return providers.filter(configuration)
}

export function beginOAuth(provider: Provider, state: string) {
  const config = configuration(provider)
  check(config, 'Sign-in provider unavailable.', 404)
  check(state, 'Missing sign-in state.')
  const verifier = randomBytes(32).toString('base64url')
  const nonce = randomBytes(32).toString('base64url')
  const google = provider === 'google'
  const endpoint = google
    ? 'https://accounts.google.com/o/oauth2/v2/auth'
    : 'https://x.com/i/oauth2/authorize'
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirect,
    scope: google ? 'openid email profile' : 'tweet.read users.read',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })
  if (google) params.set('nonce', nonce)
  return { url: endpoint + '?' + params.toString().replaceAll('+', '%20'), verifier, nonce }
}

async function providerJson(endpoint: string, init: RequestInit) {
  const response = await fetch(endpoint, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  check(response.ok, 'Provider unavailable.')
  return response.json()
}

function displayName(value: unknown) {
  return typeof value === 'string' && value.trim() ? { name: value.trim() } : {}
}

async function googleIdentity(token: unknown, clientId: string, nonce: string): Promise<Identity> {
  check(typeof token === 'string', 'Missing ID token.')
  const { payload } = await jwtVerify(token, googleKeys, {
    algorithms: ['RS256'],
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: clientId,
    requiredClaims: ['sub', 'exp', 'iat', 'nonce'],
    maxTokenAge: 600,
    clockTolerance: 5,
  })
  check(payload.nonce === nonce, 'Invalid nonce.')
  // This web app accepts tokens issued solely to its own OAuth client.
  check(
    payload.aud === clientId && (payload.azp === undefined || payload.azp === clientId),
    'Invalid client.',
  )
  check(typeof payload.sub === 'string' && /^[!-~]{1,255}$/.test(payload.sub), 'Invalid subject.')
  const email = payload.email_verified === true && typeof payload.email === 'string' && payload.email.trim()
  return { subject: payload.sub, ...displayName(payload.name), ...(email ? { email } : {}) }
}

// The caller consumes the browser-bound state before exchanging the authorization code.
export async function finishOAuth(
  provider: Provider,
  code: string,
  verifier: string,
  nonce: string,
): Promise<Identity> {
  const config = configuration(provider)
  check(config, 'Sign-in provider unavailable.', 404)
  check(code && verifier && nonce, 'Incomplete sign-in request.')
  const { clientId, secret, redirect } = config
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
  })
  try {
    if (provider === 'google') {
      body.set('client_id', clientId)
      body.set('client_secret', secret)
      const tokens = await providerJson('https://oauth2.googleapis.com/token', { method: 'POST', body })
      return await googleIdentity(tokens.id_token, clientId, nonce)
    }

    const credentials = Buffer.from(clientId + ':' + secret).toString('base64')
    const tokens = await providerJson('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      body,
      headers: { Authorization: 'Basic ' + credentials },
    })
    check(typeof tokens.access_token === 'string' && tokens.access_token, 'Missing access token.')
    const { data } = await providerJson('https://api.x.com/2/users/me', {
      headers: { Authorization: 'Bearer ' + tokens.access_token },
    })
    // Preserve the decimal string exactly. Numeric IDs can lose precision in JavaScript.
    check(typeof data?.id === 'string' && /^[0-9]{1,20}$/.test(data.id), 'Invalid subject.')
    return { subject: data.id, ...displayName(data.name) }
  } catch {
    // Never surface provider bodies, client secrets, JWTs or authorization codes to the caller.
    throw Object.assign(new Error('Sign-in failed. Please try again.'), { status: 400 })
  }
}
