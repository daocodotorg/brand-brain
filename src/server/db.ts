import { heldBrand, bookTools } from '../domain/agentSafety'
import { installationStorage, sessionCookie } from './deployment'
import { migrate } from './migrations'
import { beforeEdit, readBrand, storeEdit, storeNewBrand, type Projection } from './brandStore'
import postgres from 'postgres'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { check, str, type Brand, type Actor } from '../domain/types'
import { quotaMessage } from '../domain/storage'

export const sql = postgres(process.env.DATABASE_URL!, { max: 12, onnotice: () => {} })
export type Tx = postgres.TransactionSql
export const token = () => randomBytes(32).toString('base64url')
export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export const enrollment = process.env.SETUP_TOKEN || token()
export async function init() {
  await sql.begin(async (tx) => {
    await migrate(tx)
  })
  if (!process.env.SETUP_TOKEN && (await fresh())) console.log('First owner setup token:', enrollment)
}
export async function fresh() {
  return !(await sql`select 1 from people limit 1`).length
}
export function passwordHash(password: string, salt = token()) {
  check(
    typeof password === 'string' && password.length >= 12 && password.length <= 256,
    'Choose a password of 12–256 characters.',
  )
  return new Promise<string>((resolve, reject) =>
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (e, key) =>
      e ? reject(e) : resolve(salt + '.' + key.toString('hex')),
    ),
  )
}
export async function createPerson(tx: Tx, args: any) {
  const name = str(args.name, 'name', 100),
    email = str(args.email, 'email', 240).toLowerCase()
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter an email address.')
  const id = crypto.randomUUID(),
    password = await passwordHash(args.password)
  await tx`insert into people values (${id},${name},${email},${password})`
  return { id, name }
}
export async function login(email: string, password: string) {
  const [p] = await sql`select * from people where email=${str(email, 'email', 240).toLowerCase()}`
  const value = await passwordHash(password, p?.password?.split('.')[0])
  check(
    p?.password && timingSafeEqual(Buffer.from(value), Buffer.from(p.password)),
    'Invalid email or password',
    401,
  )
  return { id: p.id as string, name: p.name as string }
}
export async function session(tx: Tx, p: { id: string; name: string }) {
  const raw = token()
  await tx`insert into credentials values(${digest(raw)},${p.id},null,${p.name},now()+interval '7 days')`
  return raw
}
const sessionPattern = new RegExp('(?:^|;\\s*)' + sessionCookie + '=([\\w-]+)')
export function credential(r: Request) {
  const auth = r.headers.get('authorization')
  const raw = auth ? auth.match(/^Bearer (\S+)$/i)?.[1] : r.headers.get('cookie')?.match(sessionPattern)?.[1]
  check(raw, 'Sign in to continue', 401)
  return { hash: digest(raw), agent: !!auth }
}
export async function authenticate(tx: Tx, r: Request, personOnly = false) {
  const { hash, agent } = credential(r)
  const [p] =
    await tx`select person,agent,name,paused,book_only,handoff_blocked from credentials where digest=${hash} and expires>now() for share`
  check(p && !p.paused && !!p.agent === agent, 'Sign in to continue', 401)
  check(!personOnly || !agent, 'A human account is required', 403)
  return {
    ...(agent && { bookOnly: !!p.book_only, handoffBlocked: !!p.handoff_blocked }),
    id: (p.agent ?? p.person) as string,
    name: p.name as string,
    person: p.person as string,
    kind: agent ? ('agent' as const) : ('person' as const),
  }
}
export type Principal = Awaited<ReturnType<typeof authenticate>>
export async function brandsFor(tx: Tx, p: Principal) {
  return await tx`select b.id,b.state->>'name' as name,case when ${!!p.bookOnly} then 'viewer' when ${p.kind}='agent' then 'editor' else a.role end as role from access a join brands b on b.id=a.brand where a.person=${p.person} and (${p.kind}='person' or (a.role='owner' and exists(select 1 from grants g where g.agent=${p.id} and g.brand=a.brand))) order by b.state->>'createdAt'`
}
// Check current membership before returning the empty standalone installation set.
export async function mcpInstallations(req: Request, brandId?: string) {
  return sql.begin(async (tx) => {
    const actor = await authenticate(tx, req)
    check(actor.kind === 'agent', 'Agent token required', 401)
    const rows = await tx`
      select g.brand
      from grants g
      join access a on a.brand=g.brand and a.person=${actor.person} and a.role='owner'
      join brands b on b.id=g.brand
      where g.agent=${actor.id} ${brandId ? tx`and g.brand=${brandId}` : tx``}
    `
    if (brandId && heldBrand(brandId)) return Object.assign(new Map(), { allowed: new Set<string>() })
    if (brandId && !rows.length) {
      const [inactive] =
        await tx`select 1 from grants g join access a on a.brand=g.brand and a.person=${actor.person} where g.agent=${actor.id} and g.brand=${brandId}`
      check(inactive, 'Brand unavailable', 403)
      return Object.assign(new Map(), { allowed: new Set<string>() })
    }
    if (actor.bookOnly) return Object.assign(new Map(), { allowed: new Set(bookTools) })
    const modules = new Map<string, { installationId: string; settingsVersion: number } | null>()
    return modules
  })
}
export async function reviewersFor(tx: Tx, id: string): Promise<Actor[]> {
  const rows = await tx`
    select p.id, p.name, a.role from access a join people p on p.id=a.person
    where a.brand=${id} and a.role in ('owner','editor')
  `
  return rows.map(({ id, name, role }) => ({ id, name, role, kind: 'person' }))
}
async function roleFor(tx: Tx, p: Principal, id: string) {
  const [row] = await tx`select a.role from access a where a.person=${p.person} and a.brand=${id}
    and (${p.kind}='person' or (a.role='owner' and exists(select 1 from grants g where g.agent=${p.id} and g.brand=a.brand)))`
  return row?.role as Actor['role'] | undefined
}

export async function scope(
  tx: Tx,
  p: Principal,
  id: string,
  write = false,
  view: Projection = { kind: 'full' },
  request?: string | null,
) {
  check(p.kind !== 'agent' || !heldBrand(id), 'Agent access paused by the operator.', 403)
  const role = await roleFor(tx, p, id)
  check(role, 'Brand unavailable', 403)
  const actor: Actor = {
    id: p.id,
    name: p.name,
    kind: p.kind,
    role: p.bookOnly ? 'viewer' : p.kind === 'agent' ? 'editor' : role,
  }
  check(!write || actor.role !== 'viewer', 'This brand is read-only', 403)

  // Independent edits may run together. Anything changing shared settings,
  // membership, reviews or dependencies takes the exclusive side of this lock.
  const shared = view.kind === 'signal' || view.kind === 'work' || view.kind === 'newWork'
  if (write) {
    await tx`select id from brands where id=${id} ${shared ? tx`for share` : tx`for update`}`
    check((await roleFor(tx, p, id)) === role, 'Access changed', 403)
    if (shared) {
      // Serialise retries before taking the item lock, including concurrent
      // attempts with the same request ID but different arguments.
      if (request)
        await tx`select pg_advisory_xact_lock(8731944,hashtext(${JSON.stringify([id, p.id, request])}))`
      if (view.kind === 'work')
        await tx`select id from brand_items where brand=${id} and kind='work' and id=${view.id} for update`
      if (view.kind === 'signal')
        await tx`select pg_advisory_xact_lock(8731945,hashtext(${JSON.stringify([id, view.source, view.externalId])}))`
    }
  }

  const brand = await readBrand(tx, id, view)
  check(brand, 'Brand unavailable', 403)
  if (p.bookOnly) brand.assets = []
  if (view.kind === 'full' || view.kind === 'command' || (view.kind === 'newWork' && view.assigneeId))
    brand.agents = (
      await tx`select c.agent as id,c.name,c.expires,c.paused,c.safety_version,c.handoff_blocked,c.book_only,g.last_success from credentials c join grants g on g.agent=c.agent where g.brand=${id} and c.expires>now()
        ${view.kind === 'newWork' ? tx`and c.agent=${view.assigneeId!}` : tx``} order by c.name`
    ).map((r) => ({
      id: r.id,
      name: r.name,
      expires: r.expires,
      lastSuccess: r.last_success,
      ...(r.paused && { paused: true }),
      ...(r.book_only && { bookOnly: true }),
      ...((r.paused || r.book_only) && { media: false, briefs: false }),
      ...(actor.role === 'owner' && { safetyVersion: r.safety_version, handoffBlocked: r.handoff_blocked }),
    }))
  const edit = write ? { before: beforeEdit(brand), shared } : undefined
  return { brand, actor, edit }
}

export { empty } from '../domain/empty'
export async function insert(tx: Tx, person: string, brand: Brand) {
  await storeNewBrand(tx, brand)
  await tx`insert into access values(${person},${brand.id},'owner')`
  return { id: brand.id, name: brand.name }
}
export async function persist(
  tx: Tx,
  b: Brand,
  options: {
    capacity?: number
    removingAccess?: boolean
    edit?: { before: ReturnType<typeof beforeEdit>; shared: boolean }
  } = {},
) {
  // Direct full-snapshot callers need the previous bytes for quota accounting.
  let edit = options.edit
  if (!edit) {
    await tx`select id from brands where id=${b.id} for update`
    const previous = await readBrand(tx, b.id)
    check(previous, 'Brand unavailable', 403)
    edit = { before: beforeEdit(previous), shared: false }
  }
  const used = await storeEdit(tx, b, edit.before, edit.shared)
  if (!options.removingAccess) {
    const capacity = options.capacity ?? installationStorage.limit
    check(used <= capacity, quotaMessage(capacity), 413)
  }
}
