import { heldBrand } from '../src/domain/agentSafety.js'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import { check, type Actor, type Brand } from '../src/domain/types.js'
import type { BrandGrant } from '../src/domain/agentPermissions.js'
import { releaseAgent } from '../src/domain/work.js'
import { context } from '../src/server/catalog.js'

type Db = MutationCtx['db']
type Agent = Doc<'agents'>
type Storage<T extends { brand: Brand }> = {
  read(db: Db, brandId: string): Promise<T>
  save(db: Db, workspace: T): Promise<void>
}

export async function owner(db: Db, person: Id<'people'>, brand: string) {
  const access = await db
    .query('memberships')
    .withIndex('member', (q) => q.eq('person', person).eq('brand', brand))
    .unique()
  return access?.role === 'owner' ? db.get(person) : null
}

// The original paired ID remains the first extra grant. Additional grants
// have their own identities and point back to the same credential.
export async function connectionGroup(db: Db, row: Agent, live = true) {
  if (!row.paired) return { primary: row, peers: [] as Agent[] }
  const primary = row.hash.startsWith('paired:') ? await db.get(row.paired) : row
  if (!primary?.paired || primary.person !== row.person || primary.hash.startsWith('paired:')) return null
  const ids = [primary.paired, ...(primary.moreBrands ?? [])]
  if (row._id !== primary._id && !ids.includes(row._id)) return null
  const peers: Agent[] = []
  for (const id of ids) {
    const peer = id === row._id ? row : await db.get(id)
    if (
      !peer ||
      peer.paired !== primary._id ||
      peer.person !== primary.person ||
      !peer.hash.startsWith('paired:')
    )
      return null
    peers.push(peer)
  }
  if (live) {
    for (const grant of [primary, ...peers]) {
      if (
        grant.expires <= Date.now() ||
        (grant._id !== row._id && !(await owner(db, row.person, grant.brand)))
      )
        return null
    }
  }
  return { primary, peers }
}

export function accessOf(agent: Agent): BrandGrant['access'] {
  return agent.independent && agent.briefs && agent.outcomes
    ? 'brain'
    : agent.proposals
      ? 'proposals'
      : 'book'
}

export async function checkBrands(db: Db, person: Id<'people'>, primary: string, requested: BrandGrant[]) {
  const seen = new Set([primary])
  check(requested.length <= 99, 'Choose up to 100 brands.')
  for (const grant of requested) {
    check(
      !seen.has(grant.brandId) && ['book', 'proposals', 'brain'].includes(grant.access),
      'Choose each brand only once.',
    )
    check(!heldBrand(grant.brandId), 'Agent access paused by the operator.', 403)
    seen.add(grant.brandId)
    check(await owner(db, person, grant.brandId), 'Choose brands you own.', 403)
  }
}

export function extraBrands(input: { additionalBrand?: BrandGrant; additionalBrands?: BrandGrant[] }) {
  check(!input.additionalBrand || !input.additionalBrands?.length, 'Choose one list of brands.')
  return input.additionalBrand ? [input.additionalBrand] : (input.additionalBrands ?? [])
}

export function pauseLearning(brand: Brand, id: string) {
  const learning = brand.learningAutomation
  if (learning && learning.agentId === id && learning.mode !== 'paused') {
    brand.learningAutomation = {
      ...learning,
      mode: 'paused',
      previousMode: learning.mode,
      version: learning.version + 1,
      hourlyRequested: undefined,
      active: undefined,
    }
  }
}

// Validate the whole selection before applying any changes. Unchanged grants
// keep their receipts, jobs, and activity, even if the checklist was reordered.
export async function syncBrands<T extends { brand: Brand }>(
  db: Db,
  { read, save }: Storage<T>,
  actor: Actor,
  primary: Agent,
  peers: Agent[],
  name: string,
  requested: BrandGrant[],
  creating = false,
) {
  await checkBrands(db, primary.person, primary.brand, requested)
  const current = new Map(peers.map((peer) => [peer.brand, peer]))
  if (primary.oauth && !creating) {
    const levels = ['book', 'proposals', 'brain']
    for (const entry of requested) {
      const peer = current.get(entry.brandId)
      check(
        peer && levels.indexOf(entry.access) <= levels.indexOf(accessOf(peer)),
        'Reconnect from the agent to allow more access.',
        403,
      )
    }
  }
  for (const peer of peers) {
    if (requested.some((x) => x.brandId === peer.brand)) continue
    const workspace = await read(db, peer.brand)
    const ctx = context(workspace.brand, actor)
    releaseAgent(workspace.brand, peer._id, ctx.now)
    pauseLearning(workspace.brand, peer._id)
    await db.delete(peer._id)
    ctx.event('agent.revoked', peer.name)
    await save(db, workspace)
  }
  const ids: Id<'agents'>[] = []
  for (const { brandId, access } of requested) {
    const peer = current.get(brandId)
    if (peer && peer.name === name && accessOf(peer) === access) {
      ids.push(peer._id)
      continue
    }
    const workspace = await read(db, brandId)
    const ctx = context(workspace.brand, actor)
    const full = access === 'brain'
    const grants = {
      name,
      independent: full,
      briefs: full,
      outcomes: full,
      proposals: access !== 'book',
      modules: [],
    }
    if (peer) {
      if (peer.briefs && !full) releaseAgent(workspace.brand, peer._id, ctx.now)
      if (!full) pauseLearning(workspace.brand, peer._id)
      await db.patch(peer._id, grants)
      ids.push(peer._id)
    } else {
      ids.push(
        await db.insert('agents', {
          ...grants,
          person: primary.person,
          brand: brandId,
          paused: primary.paused,
          handoffBlocked: primary.handoffBlocked,
          safetyVersion: primary.safetyVersion,
          paired: primary._id,
          hash: 'paired:' + primary._id + ':' + brandId,
          expires: primary.expires,
        }),
      )
    }
    ctx.event(peer ? 'agent.permissions' : 'agent.connected', name)
    await save(db, workspace)
  }
  await db.patch(primary._id, { paired: ids[0], moreBrands: ids.length > 1 ? ids.slice(1) : undefined })
}
