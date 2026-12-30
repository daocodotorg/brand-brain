import { convexTest } from 'convex-test'
import schema from '../convex/schema'
import { internal } from '../convex/_generated/api'
import { cloudApp } from '../src/cloud/api'
import { digest, token } from '../src/cloud/auth'

export function fixture(origin: string) {
  const t = convexTest(schema, {
    './_generated/api.js': () => import('../convex/_generated/api'),
    './workspace.ts': () => import('../convex/workspace'),
    './http.ts': () => import('../convex/http'),
  })
  Object.assign(process.env, {
    PUBLIC_ORIGIN: origin,
    BETTER_AUTH_SECRET: token(),
    BRAIN_GATEWAY: token(),
    CONVEX_SITE_URL: 'https://local.convex.site',
    GOOGLE_CLIENT_ID: 'google-test',
    GOOGLE_CLIENT_SECRET: 'test',
    X_CLIENT_ID: 'x-test',
    X_CLIENT_SECRET: 'test',
    RESEND_API_KEY: 'test',
    BRAIN_FROM: 'mailer@example.test',
  })
  const original = globalThis.fetch
  globalThis.fetch = (input, init) => {
    if (input === 'https://local.convex.site/gateway') return t.fetch('/gateway', init)
    throw Error('Unexpected external request')
  }
  const codes = new Map<string, string>()
  const app = cloudApp(
    async (email, code) => {
      codes.set(email, code)
    },
    async (provider) => ({ subject: provider === 'x' ? '12345678' : 'subject', name: provider + ' Member' }),
  )
  async function ownerInvite(email: string) {
    const invite = token()
    await t.mutation(internal.workspace.inviteOwner, { address: digest(email), hash: digest(invite) })
    return invite
  }
  return {
    app,
    codes,
    ownerInvite,
    t,
    restore: () => {
      globalThis.fetch = original
    },
  }
}
