import { acceptInvitation } from './enroll'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { check, str } from '../domain/types'
import { releaseAgent } from '../domain/work'
import { authenticate, digest, persist, scope, sql } from './db'
import { context } from './tools'
import { resetEditorApprovals } from '../domain/reviews'

export function mountMembers(app: Hono) {
  app.get('/api/members/:brandId', async (c) => {
    const members = await sql.begin(async (tx) => {
      const person = await authenticate(tx, c.req.raw, true)
      const id = c.req.param('brandId')
      const { actor } = await scope(tx, person, id)
      // A brand roster is shared, while login email addresses are private to the owner.
      return tx`
        select p.id, p.name, a.role ${actor.role === 'owner' ? tx`, p.email` : tx``}
        from access a join people p on a.person=p.id
        where a.brand=${id} and exists (
          select 1 from access where brand=${id} and person=${person.id}
        )
        order by (a.role='owner') desc, lower(p.name), p.id
      `
    })
    return c.json({ members })
  })

  app.post('/api/members/join', bodyLimit({ maxSize: 4096 }), async (c) => {
    const body = await c.req.json<{ invite?: string }>()
    const code = digest(str(body?.invite, 'invitation code', 128))
    const result = await sql.begin(async (tx) => {
      const person = await authenticate(tx, c.req.raw, true)
      return acceptInvitation(tx, person, code)
    })
    return c.json(result)
  })

  app.delete('/api/members/:brandId/:personId', async (c) => {
    const { brandId, personId } = c.req.param()
    await sql.begin(async (tx) => {
      const person = await authenticate(tx, c.req.raw, true)
      const { brand, actor, edit } = await scope(tx, person, brandId, true)
      check(actor.role === 'owner', 'Owner access required', 403)
      const [member] = await tx`
        delete from access a using people p
        where a.brand=${brandId} and a.person=${personId} and a.person=p.id
          and a.role in ('editor', 'viewer') returning p.name, a.role
      `
      check(member, 'No removable member in this brand', 404)
      // A future invite should never revive this person's old worker grants or claims.
      const grants = await tx`
        delete from grants g using credentials c
        where c.person=${personId} and g.agent=c.agent and g.brand=${brandId} returning g.agent
      `
      if (member.role === 'editor') resetEditorApprovals(brand)
      const ctx = context(brand, actor)
      for (const id of [personId, ...grants.map((g) => g.agent)]) releaseAgent(brand, id, ctx.now)
      ctx.event('member.removed', member.name)
      await persist(tx, brand, { edit, removingAccess: true })
    })
    return c.json({ ok: true })
  })
}
