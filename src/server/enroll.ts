import { sessionCookie } from './deployment'
import type { Context } from 'hono'
import { setCookie } from 'hono/cookie'
import { check, str } from '../domain/types'
import { saveRecord } from '../domain/knowledge'
import { context } from './tools'
import { resetEditorApprovals } from '../domain/reviews'
import { beforeEdit } from './brandStore'
import { type Tx, empty, insert, scope, persist } from './db'

export function issueSession(c: Context, raw: string) {
  setCookie(c, sessionCookie, raw, {
    httpOnly: true,
    sameSite: 'Strict',
    secure: (process.env.PUBLIC_ORIGIN || c.req.url).startsWith('https:'),
    path: '/',
    maxAge: 604800,
  })
}

export async function reserveSetup(tx: Tx) {
  await tx`lock table people in exclusive mode`
  check(!(await tx`select 1 from people limit 1`).length, 'Already initialized', 409)
}
type Person = { id: string; name: string }
export async function setupBrand(tx: Tx, p: Person, data: Record<string, unknown>) {
  const brand = empty(str(data.brand, 'brand name', 100))
  const ctx = context(brand, { ...p, role: 'owner', kind: 'person' })
  if (typeof data.profile === 'string' && data.profile.trim())
    saveRecord(ctx, {
      section: 'profile',
      title: 'About ' + brand.name,
      body: data.profile,
      source: data.source || 'Owner introduction',
    })
  if (typeof data.goal === 'string' && data.goal.trim())
    saveRecord(ctx, { section: 'goals', title: 'Current goal', body: data.goal })
  return insert(tx, p.id, brand)
}
export async function acceptInvitation(tx: Tx, p: Person, inviteHash: string) {
  const [inv] =
    await tx`delete from invitations where digest=${inviteHash} and expires>now() and role in ('editor','viewer') returning brand,role`
  check(inv, 'Invitation is invalid or expired', 403)
  await tx`select id from brands where id=${inv.brand} for update`
  const [changed] = await tx`
    insert into access values(${p.id},${inv.brand},${inv.role})
    on conflict(person,brand) do update set role=excluded.role
    where access.role='viewer' and excluded.role='editor' returning role
  `
  const { brand, actor } = await scope(tx, { ...p, kind: 'person', person: p.id }, inv.brand, false, {
    kind: 'command',
  })
  const edit = { before: beforeEdit(brand), shared: false }
  if (changed?.role === 'editor') resetEditorApprovals(brand)
  context(brand, actor).event('member.invitation_accepted', p.name + ' · ' + actor.role)
  await persist(tx, brand, { edit })
  return { id: brand.id, role: actor.role }
}
