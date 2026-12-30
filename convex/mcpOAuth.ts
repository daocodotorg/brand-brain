import { checkBrands, extraBrands, owner } from './agentBrands'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import { check, str, type Args } from '../src/domain/types'
import { put, ticket } from './tickets'

const minute = 60_000
const expired = 'This connection request expired. Connect again from your agent.'
export const inviteOnly = () => process.env.BRAIN_INVITE_ONLY === '1'

type Operations = {
  createBrand(person: Id<'people'>, name: string): Promise<string>
  learning(brandId: string): Promise<unknown>
  agent(operation: string, data: Args): Promise<any>
}

// Only the gateway can dispatch these operations. The browser never chooses
// a callback or a client ID. Consume credentials and change grants atomically.
export async function mcpAuthorization({ db }: MutationCtx, op: string, d: Args, ops: Operations) {
  const clientKey = 'mcp-client:' + d.client
  if (op === 'mcp:register') {
    await put(db, clientKey, d.metadata, 365 * 86400000)
    return true
  }
  if (op === 'mcp:client') return ticket(db, clientKey)

  const reservation = (url: string) => 'mcp-dedicated:' + url
  if (op === 'mcp:dedicated') {
    const brandId = str(d.brandId, 'brand', 128)
    check(await owner(db, d.person, brandId), 'Only a brand owner can connect an agent.', 403)
    await put(db, reservation(d.resource), { person: d.person, brandId }, 60 * minute)
    return true
  }
  const key = 'mcp-flow:' + d.key
  if (op === 'mcp:begin') {
    if (d.flow.dedicated)
      check(
        await ticket(db, reservation(d.flow.resource)),
        'This setup URL has expired or was already used. Copy a new URL in Settings.',
        400,
      )
    await put(db, key, d.flow, 15 * minute)
    return true
  }
  if (op === 'mcp:flow' || op === 'mcp:decide') {
    const flow = await ticket(db, key, op === 'mcp:decide')
    check(
      flow &&
        (flow.resource === d.resource || (flow.dedicated && flow.resource.startsWith(d.resource + '/'))),
      expired,
      400,
    )
    const { name, redirect, state, client, resource, challenge } = flow
    if (flow.dedicated) {
      const setup = await ticket(db, reservation(resource))
      check(setup, expired, 400)
      if (op === 'mcp:flow')
        return {
          name,
          redirect,
          dedicated: true,
          inviteOnly: true,
          ...(setup.person === d.person && { primary: setup.brandId }),
        }
      if (d.grant)
        check(
          setup.person === d.person && setup.brandId === d.grant.brandId,
          'Use the account and brand that created this URL.',
          403,
        )
    }
    if (op === 'mcp:flow') return { name, redirect, ...(inviteOnly() && { inviteOnly: true }) }
    if (!d.grant) return { redirect, state }

    const person = d.person as Id<'people'>
    check(await db.get(person), 'Sign in again.', 401)
    let brandId = d.grant.brandId
    if (!brandId) {
      check(!inviteOnly(), 'Use an owner invitation before connecting your agent.', 403)
      const prior = await db
        .query('memberships')
        .withIndex('member', (q) => q.eq('person', person))
        .first()
      check(!prior, 'Select an existing brand or use an invitation.', 403)
      brandId = await ops.createBrand(person, str(d.grant.brand, 'brand name', 100))
    }
    const membership = await db
      .query('memberships')
      .withIndex('member', (q) => q.eq('person', person).eq('brand', brandId))
      .unique()
    check(membership?.role === 'owner', 'Only a brand owner can connect an agent.', 403)
    const { agent, independent, briefs, outcomes, proposals, installations } = d.grant
    const extra = extraBrands(d.grant)
    if (extra.length) {
      check(d.grant.brandId, 'Select an existing primary brand.')
      await checkBrands(db, person, brandId, extra)
    }
    await put(
      db,
      'mcp-code:' + d.code,
      {
        client,
        resource,
        challenge,
        ...(flow.dedicated && { dedicated: true }),
        redirect,
        grant: {
          person,
          brandId,
          name: agent,
          ...(extra.length && { additionalBrands: extra }),
          independent,
          briefs,
          outcomes,
          proposals,
          ...(d.grant.learning && { learning: d.grant.learning }),
          installations,
          modules: Object.keys(installations),
        },
      },
      minute,
    )
    return { redirect, state }
  }
  if (op === 'mcp:modules') {
    const membership = await db
      .query('memberships')
      .withIndex('member', (q) => q.eq('person', d.person).eq('brand', d.brandId))
      .unique()
    check(membership?.role === 'owner', 'Only a brand owner can connect an agent.', 403)
    const modules = {}
    return d.withLearning ? { modules, learning: await ops.learning(d.brandId) } : modules
  }

  const oauth = {
    client: d.client,
    resource: d.resource,
    accessExpires: Date.now() + 15 * minute,
    refreshHash: d.refreshHash,
  }
  let id: Id<'agents'>
  let expires: number
  if (op === 'mcp:exchange') {
    const codeKey = 'mcp-code:' + d.code
    const code = await ticket(db, codeKey)
    if (
      !code ||
      code.client !== d.client ||
      code.resource !== d.resource ||
      code.challenge !== d.challenge ||
      code.redirect !== d.redirect
    )
      return null
    // Only a replay with the same client, verifier and callback can revoke
    // the resulting connection. Never issue twice, even on concurrent requests.
    if (code.spent) {
      const agent = await db.get(code.spent as Id<'agents'>)
      if (agent) await ops.agent('agent:revoke', { person: agent.person, id: agent._id })
      return null
    }
    // Consume in the same transaction as agent creation, even for parallel consent tabs.
    if (code.dedicated && !(await ticket(db, reservation(code.resource), true))) return null
    const created = await ops.agent('agent:create', { ...code.grant, hash: d.hash, oauth })
    id = created.id
    expires = Date.parse(created.expires)
    const { client, resource, challenge, redirect } = code
    await put(db, codeKey, { client, resource, challenge, redirect, spent: id }, minute)
  } else {
    check(op === 'mcp:refresh' || op === 'mcp:revoke', 'Unknown operation.', 404)
    const refresh = await ticket(db, 'mcp-refresh:' + d.presented)
    const agent = refresh
      ? await db.get(refresh.id as Id<'agents'>)
      : op === 'mcp:revoke'
        ? await db
            .query('agents')
            .withIndex('hash', (q) => q.eq('hash', d.presented))
            .unique()
        : null
    if (
      !agent?.oauth ||
      agent.oauth.client !== d.client ||
      agent.oauth.resource !== d.resource ||
      agent.expires <= Date.now()
    )
      return null
    id = agent._id
    expires = agent.expires
    const membership = await db
      .query('memberships')
      .withIndex('member', (q) => q.eq('person', agent.person).eq('brand', agent.brand))
      .unique()
    if (membership?.role !== 'owner') return null
    // Retain spent refresh digests until the family expires. Replay revokes
    // the whole connection, including any access token minted in the meantime.
    if (op === 'mcp:revoke' || agent.oauth.refreshHash !== d.presented) {
      await ops.agent('agent:revoke', { person: agent.person, id })
      return null
    }
    await db.patch(id, { hash: d.hash, oauth })
  }
  await put(db, 'mcp-refresh:' + d.refreshHash, { id }, expires - Date.now())
  return { expiresIn: Math.ceil((Math.min(expires, oauth.accessExpires) - Date.now()) / 1000) }
}
