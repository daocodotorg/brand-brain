import { timingSafeEqual } from 'node:crypto'
import { betterAuth } from 'better-auth/minimal'
import { type createAdapterFactory } from 'better-auth/adapters'
import { createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { z } from 'zod'
import { check } from '../domain/types.js'

export function configure(
  secret: string,
  adapter: ReturnType<typeof createAdapterFactory>,
  sessionCookie: string,
  passwordHash?: (password: string, salt?: string) => Promise<string>,
) {
  return betterAuth({
    baseURL: process.env.PUBLIC_ORIGIN,
    secret,
    database: adapter,
    telemetry: { enabled: false },
    advanced: {
      database: { joins: true },
      useSecureCookies: false,
      cookiePrefix: 'brain_hosted',
      cookies: { session_token: { name: sessionCookie } },
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'strict',
        secure: process.env.PUBLIC_ORIGIN!.startsWith('https:'),
      },
    },
    session: { expiresIn: 604800, disableSessionRefresh: true, cookieCache: { enabled: false } },
    emailAndPassword: passwordHash && {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 256,
      password: {
        hash: passwordHash,
        verify: async ({ hash, password }) => {
          const actual = Buffer.from(await passwordHash(password, hash.split('.')[0]))
          const expected = Buffer.from(hash)
          return actual.length === expected.length && timingSafeEqual(actual, expected)
        },
      },
    },
    // No auth.handler is mounted. Only trusted enrollment, email and OAuth
    // handlers can issue a session by person ID after checking their proof.
    plugins: [
      {
        id: 'brain-internal',
        endpoints: {
          establish: createAuthEndpoint(
            '/establish',
            { method: 'POST', body: z.object({ person: z.string() }) },
            async (ctx) => {
              const user = await ctx.context.internalAdapter.findUserById(ctx.body.person)
              check(user, 'Account unavailable', 401)
              const session = await ctx.context.internalAdapter.createSession(user.id)
              await setSessionCookie(ctx, { session, user })
              return ctx.json({ ok: true })
            },
          ),
        },
      },
    ],
  })
}
