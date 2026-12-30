import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { check } from '../domain/types'
import { serverPermissions, type PermissionState } from '../domain/agentPermissions'
import { changeSafety, safetyChange, controlLabels } from '../domain/agentSafety'
import { holdAgent, releaseAgent } from '../domain/work'
import { context } from './catalog'
import { authenticate, token, digest, persist, scope, sql } from './db'

// PostgreSQL credentials have brand-wide access. Only the issuing owner can
// change the list. Serialize with token use, membership changes and revocation.
export function mountAgentPermissions(app: Hono) {
  app.post('/api/agents/:id/safety', bodyLimit({ maxSize: 4096 }), async (c) => {
    const input = safetyChange.safeParse(await c.req.json())
    check(input.success, 'Choose a valid agent control.')
    const id = c.req.param('id')
    return c.json(
      await sql.begin(async (tx) => {
        const person = await authenticate(tx, c.req.raw, true)
        const [agent] =
          await tx`select name, paused, safety_version as "safetyVersion", book_only as "bookOnly",
         handoff_blocked as "handoffBlocked" from credentials where person=${person.id} and agent=${id} and expires>now() for update`
        check(agent, 'Only the issuing owner can change this connection.', 403)
        const grants = await tx`select brand from grants where agent=${id} order by brand`
        check(
          grants.some((g) => g.brand === input.data.brandId),
          'Brand unavailable',
          403,
        )
        const next = { ...agent, ...changeSafety(agent, input.data) }
        for (const g of grants) {
          const { brand, actor } = await scope(tx, person, g.brand, true)
          check(actor.role === 'owner', 'Owner access required.', 403)
          const ctx = context(brand, actor)
          if (input.data.action === 'pause' || input.data.action === 'bookOnly') holdAgent(brand, id, ctx.now)
          ctx.event('agent.permissions', controlLabels[input.data.action] + ' · ' + agent.name)
          await persist(tx, brand, {
            removingAccess: next.paused || next.bookOnly || input.data.action === 'blockHandoff',
          })
        }
        await tx`update credentials set paused=${!!next.paused}, safety_version=${next.safetyVersion},
         book_only=${!!next.bookOnly}, handoff_blocked=${!!next.handoffBlocked} where agent=${id}`
        return { ok: true }
      }),
    )
  })
  app.post('/api/agents/:id/rotate', bodyLimit({ maxSize: 1024 }), async (c) => {
    const input = serverPermissions.safeParse(await c.req.json())
    check(input.success && !input.data.update, 'Choose the agent’s brand.')
    const { brandId } = input.data
    const id = c.req.param('id')
    const raw = 'dbb_' + token()
    await sql.begin(async (tx) => {
      const person = await authenticate(tx, c.req.raw, true)
      const [agent] =
        await tx`select name from credentials where person=${person.id} and agent=${id} and expires>now() for update`
      check(agent, 'Only the owner who connected this agent can rotate its token.', 403)
      const grants =
        await tx`select g.brand,a.role from grants g left join access a on a.brand=g.brand and a.person=${person.id} where g.agent=${id}`
      check(
        grants.some((g) => g.brand === brandId) && grants.every((g) => g.role === 'owner'),
        'Owner access required.',
        403,
      )
      const { brand, actor } = await scope(tx, person, brandId, true)
      check(actor.role === 'owner', 'Owner access required.', 403)
      await tx`update credentials set digest=${digest(raw)} where agent=${id}`
      context(brand, actor).event('agent.rotated', agent.name)
      await persist(tx, brand)
    })
    return c.json({ token: raw })
  })
  app.post('/api/agents/:id/permissions', bodyLimit({ maxSize: 65536 }), async (c) => {
    const input = serverPermissions.safeParse(await c.req.json())
    check(input.success, 'Choose valid agent permissions.')
    const { brandId, update } = input.data
    const id = c.req.param('id')
    return c.json(
      await sql.begin(async (tx) => {
        const person = await authenticate(tx, c.req.raw, true)
        const [agent] =
          await tx`select name from credentials where person=${person.id} and agent=${id} and expires>now() for update`
        check(agent, 'Only the owner who connected this agent can edit its access.', 403)
        const prior =
          await tx`select g.brand, a.role from grants g join access a on a.brand=g.brand and a.person=${person.id} where g.agent=${id} order by g.brand`
        const brandIds = prior.map((g) => String(g.brand))
        check(
          brandIds.includes(brandId) && prior.every((g) => g.role === 'owner'),
          'Owner access required.',
          403,
        )
        const next = update?.grant
        const ids = new Set(next?.brandIds ?? brandIds)
        const all = [...new Set([...brandIds, ...ids])].sort()
        const workspaces = new Map<string, Awaited<ReturnType<typeof scope>>>()
        for (const key of update ? all : [brandId]) {
          const target = await scope(tx, person, key, !!update, { kind: 'command' })
          check(target.actor.role === 'owner', 'Only brand owners can change agent access.', 403)
          workspaces.set(key, target)
        }
        const modules: string[] = []
        const grant = { name: String(agent.name), brandIds, modules }
        const version = digest(JSON.stringify([id, grant]))
        if (!update || !next)
          return { scoped: false, grant, brandId, version, modules } satisfies PermissionState
        check(version === update.version, 'Permissions changed. Reopen this agent and try again.', 409)
        check(!next.modules.length, 'Invalid permissions.')
        await tx`update credentials set name=${next.name} where agent=${id}`
        for (const [key, target] of workspaces) {
          const { brand, actor } = target
          const ctx = context(brand, actor)
          const existing = brandIds.includes(key)
          if (!ids.has(key)) {
            await tx`delete from grants where agent=${id} and brand=${key}`
            releaseAgent(brand, id, ctx.now)
            ctx.event('agent.revoked', agent.name)
          } else if (!existing) {
            await tx`insert into grants(agent,brand) values(${id},${key})`
            ctx.event('agent.connected', next.name)
          } else {
            if (key !== brandId && agent.name === next.name) continue
            ctx.event('agent.permissions', next.name)
          }
          await persist(tx, brand, { edit: target.edit, removingAccess: !ids.has(key) })
        }
        return { ok: true }
      }),
    )
  })
}
