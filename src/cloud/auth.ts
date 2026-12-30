import { createHash, randomBytes } from 'node:crypto'
import { createAdapterFactory, type CustomAdapter } from 'better-auth/adapters'
import { check } from '../domain/types.js'
import { configure } from './session.js'

export const cookieName = 'brain_hosted'
export const token = () => randomBytes(32).toString('base64url')
export const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

export async function gateway(op: string, data: Record<string, unknown>) {
  const url = process.env.CONVEX_SITE_URL
  const secret = process.env.BRAIN_GATEWAY
  const local =
    !process.env.VERCEL && process.env.BRAIN_CONVEX_SELF_HOSTED === '1' && url === 'http://backend:3211'
  check(
    (url?.startsWith('https://') || local) && secret && secret.length >= 32,
    'Hosted is not configured.',
    503,
  )
  const response = await fetch(url + '/gateway', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({ op, data }),
  })
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}))
    check(false, error || 'Workspace unavailable.', response.status)
  }
  return response.json()
}

function unsupported(): never {
  throw Error('Unsupported identity operation')
}

const adapter = createAdapterFactory({
  config: { adapterId: 'brain-convex', transaction: false },
  adapter: (): CustomAdapter => ({
    async findOne<T>({ model, where }: Parameters<CustomAdapter['findOne']>[0]) {
      if (where.length !== 1 || where[0].operator !== 'eq') unsupported()
      const { field, value } = where[0]
      if (typeof value !== 'string') unsupported()
      if (model === 'user' && field === 'id') return (await gateway('person', { id: value })) as T
      if (model !== 'session' || field !== 'token') unsupported()
      const hash = digest(value)
      const row = await gateway('session', { hash })
      if (!row) return null
      const createdAt = new Date(row.expires - 604800000)
      return {
        id: hash,
        token: value,
        userId: row.person,
        createdAt,
        updatedAt: createdAt,
        expiresAt: new Date(row.expires),
        user: await gateway('person', { id: row.person }),
      } as T
    },
    async create({ model, data }) {
      if (model !== 'session') unsupported()
      await gateway('issue', {
        person: data.userId,
        hash: digest(data.token),
        expires: new Date(data.expiresAt).getTime(),
      })
      return data
    },
    async delete({ model, where }) {
      if (
        model !== 'session' ||
        where.length !== 1 ||
        where[0].field !== 'token' ||
        where[0].operator !== 'eq' ||
        typeof where[0].value !== 'string'
      )
        unsupported()
      await gateway('logout', { hash: digest(where[0].value) })
    },
    async findMany<T>({ model, where }: Parameters<CustomAdapter['findMany']>[0]) {
      if (model === 'account' && where?.length === 1 && where[0].field === 'userId') return []
      if (model !== 'session' || !where) unsupported()
      const session = await this.findOne<T>({ model, where })
      return session ? [session] : []
    },
    update: unsupported,
    updateMany: unsupported,
    deleteMany: unsupported,
    count: unsupported,
  }),
})
let instance: ReturnType<typeof configure> | undefined
function auth() {
  const secret = process.env.BETTER_AUTH_SECRET
  check(secret && secret.length >= 32, 'Hosted is not configured.', 503)
  return (instance ??= configure(secret, adapter, cookieName))
}
export async function establish(person: string) {
  const response = await auth().api.establish({ body: { person }, asResponse: true })
  const cookie = response.headers.getSetCookie().find((s) => s.startsWith(cookieName + '='))
  check(response.ok && cookie, 'Could not create your session. Sign in again.', 503)
  return cookie
}
export async function session(req: Request) {
  const info = await auth().api.getSession({ headers: req.headers })
  check(info, 'Sign in to continue', 401)
  return { person: info.user.id, link: digest(info.session.token) }
}
export async function signOut(req: Request) {
  const { link } = await session(req)
  await auth().api.signOut({ headers: req.headers })
  check(!(await gateway('session', { hash: link })), 'Sign-out failed.', 503)
}
