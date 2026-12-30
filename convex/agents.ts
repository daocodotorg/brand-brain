import { owner, connectionGroup, accessOf, syncBrands, extraBrands, pauseLearning } from './agentBrands'
import { playbookSource } from '../src/domain/playbooks.js'
import { holdAgent } from '../src/domain/work.js'
import {
  heldBrand,
  uncertainHandoff,
  agentAction,
  allowance,
  budgets,
  changeSafety,
  controlLabels,
  checkQueue,
  reviewScope,
  canCoalesce,
  pendingReview,
  type SafetyChange,
} from '../src/domain/agentSafety.js'
import { reserve } from './agentSafety'
import { ticket, put } from './tickets'
import { proposalTools } from '../src/cloud/proposals.js'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import {
  briefOperations,
  grantedTool,
  handoffs,
  hostedTools,
  independentAccess,
  mediaOperations,
  preferenceTools,
  reviewOperations,
} from '../src/cloud/agentTools.js'
import { agentSignals, checkSignalRetry } from '../src/cloud/agentSignals.js'
import { checkBriefRetry } from '../src/domain/briefs.js'
import { checkLearningRetry, learningOperations, learningTools } from '../src/domain/learningQueue.js'
import { currentRecords, draftCitations, relatedWork } from '../src/domain/knowledge.js'
import { requireMediaTask } from '../src/domain/mediaRequests.js'
import { isModule, latestWorkReviews, moduleKeys } from '../src/domain/modules.js'
import { briefMeasurements, checkResultRetry, checkWorkResultRetry } from '../src/domain/outcomes.js'
import { approvedBrief, signedDraft } from '../src/domain/reviews.js'
import { check, str, type Actor, type Args, type Brand, type Role } from '../src/domain/types.js'
import { releaseAgent } from '../src/domain/work.js'
import { context } from '../src/server/catalog.js'

import type { ScopedGrant, PermissionState } from '../src/domain/agentPermissions.js'

type Db = MutationCtx['db']
type Agent = Doc<'agents'>
type Storage<T extends { brand: Brand }> = {
  read: (db: Db, id: string) => Promise<T>
  save: (db: Db, workspace: T) => Promise<void>
}

export async function activeAgents(db: Db, brand: Brand, role: Role = 'editor'): Promise<Brand['agents']> {
  const rows = await db
    .query('agents')
    .withIndex('brand', (q) => q.eq('brand', brand.id).gt('expires', Date.now()))
    .collect()
  const issuers = [...new Set(rows.map((row) => row.person))]
  const people = await Promise.all(issuers.map((id) => owner(db, id, brand.id)))
  const valid = new Set(people.map((person) => person?._id))
  const groups = await Promise.all(
    rows.map((row) => (valid.has(row.person) ? connectionGroup(db, row) : null)),
  )
  const current = new Map(rows.map((row, i) => [row._id, groups[i]]))
  return rows
    .filter((row) => current.get(row._id))
    .map((row) => {
      const modules = installations(brand, row).map(({ module }) => module)
      return {
        id: row._id,
        name: row.name,
        ...(row.paused && { paused: true }),
        ...(role === 'owner' && row.safetyVersion && { safetyVersion: row.safetyVersion }),
        ...(role === 'owner' && row.handoffBlocked && { handoffBlocked: true }),
        media: !row.paused && row.media === true,
        briefs: !row.paused && row.briefs === true,
        ...(row.briefs && role !== 'viewer' && { briefModules: modules }),
        ...(role === 'owner' && {
          access: {
            ...(independentAccess(row) && { independent: true }),
            ...(row.proposals && { proposals: true }),
            ...(current.get(row._id)?.primary.oauth && {
              oauth: true,
              mcpUrl: current.get(row._id)!.primary.oauth!.resource,
            }),
            ...(row.paired && { brandCount: 1 + current.get(row._id)!.peers.length }),
            outcomes: row.outcomes === true,
            reporter: row.reporter === true,
            modules,
          },
        }),
        expires: new Date(row.expires).toISOString(),
        lastSuccess: row.lastSuccess ? new Date(row.lastSuccess).toISOString() : null,
      }
    })
}

async function authenticateGroup(db: Db, hash: string) {
  const agent = await db
    .query('agents')
    .withIndex('hash', (q) => q.eq('hash', hash))
    .unique()
  check(
    agent &&
      !agent.paused &&
      agent.expires > Date.now() &&
      (!agent.oauth || agent.oauth.accessExpires > Date.now()) &&
      (await owner(db, agent.person, agent.brand)),
    'Invalid agent token',
    401,
  )
  const group = await connectionGroup(db, agent)
  check(
    group && group.primary._id === agent._id && !group.peers.some((p) => p.paused),
    'Invalid agent token',
    401,
  )
  check(
    !heldBrand(agent.brand) && !group.peers.some((p) => heldBrand(p.brand)),
    'Agent access paused by the operator.',
    403,
  )
  return { primary: agent, peers: group.peers }
}
export async function authenticateAgent(db: Db, hash: string) {
  return (await authenticateGroup(db, hash)).primary
}

export async function libraryPrincipal(
  db: Db,
  hash: string,
  brandId: string,
  operation: 'get_asset' | 'upload_asset',
) {
  const { primary, peers } = await authenticateGroup(db, hash)
  const agent = [primary, ...peers].find((row) => row.brand === brandId)
  check(agent && grantedTool(agent, operation), 'Library access requires Full Brain access.', 403)
  return agent
}

export async function mediaPrincipal(db: Db, hash: string, brandId: string) {
  const agent = await authenticateAgent(db, hash)
  check(agent.brand === brandId && agent.media && !agent.reporter, 'Media access unavailable.', 403)
  return agent
}

function installations(brand: Brand, agent: Agent) {
  return moduleKeys.flatMap((module) => {
    const state = brand.modules?.[module]
    if (!state?.id || !agent.modules.some((m) => m.key === module && m.installationId === state.id)) return []
    return [
      {
        module,
        mode: 'demo',
        connected: true,
        installationId: state.id,
        version: state.version,
        operations: [
          ...(!agent.reporter ? handoffs.filter((name) => hostedTools[name]?.module === module) : []),
          ...(agent.outcomes && hostedTools.record_result ? ['record_result'] : []),
        ],
      },
    ]
  })
}

async function readBook(db: Db, brand: Brand, actor: Actor, name: string, args: Args, agent: Agent) {
  // Briefs also consume Work, pending reviews and scheduled revisions. Give the
  // domain reader only the current Book so none can affect summaries or counts.
  const ctx = context(brand, actor)
  const records = currentRecords(brand, ctx.now)
  const entries = records
    .filter(({ revision }) => !revision.signal)
    // The full Book has already checked the measurement versions. Never expose
    // private result identifiers or require the reader to have the writer's grants.
    .map(({ entry, revision: { basis: _basis, ...revision } }) => ({
      ...revision,
      id: entry.id,
      locked: entry.locked,
      revisions: [revision],
    }))
  const independent = independentAccess(agent)
  const evidence = []
  if (name === 'get_brief' && agent.briefs && agent.outcomes) {
    const signals = records.filter(({ revision }) => revision.signal && revision.author.kind === 'agent')
    // Recheck the writer's current grant and its issuer before reusing a
    // shared observation, even when the reader has full Brain access.
    const writers = new Set([actor.id])
    if (independent && signals.some(({ revision }) => revision.author.id !== actor.id))
      for (const peer of await activeAgents(db, brand, 'owner'))
        if (!peer.paused && peer.access?.independent) writers.add(peer.id)
    const source = {
      ...brand,
      entries: signals.filter(({ revision }) => writers.has(revision.author.id)).map(({ entry }) => entry),
    }
    evidence.push(...briefMeasurements(source, actor.id, ctx.now, independent))
    if (independent) evidence.push(...agentSignals(source, actor.id, ctx.now))
  }
  ctx.brand = {
    ...brand,
    entries: [...entries, ...evidence],
    work: [],
    reviews: [],
    messages: [],
    events: [],
    agents: [],
    assets: [],
    playbooks: [],
    modules: undefined,
    settings: { identity: brand.settings.identity, book: brand.settings.book },
  }
  const result = hostedTools[name].run(ctx, args)
  if (name === 'get_record') {
    const { author, proposedBy, reviewId, ...record } = result
    return record
  }
  return result
}

async function reviewers(db: Db, brand: string): Promise<Actor[]> {
  const members = await db
    .query('memberships')
    .withIndex('brand', (q) => q.eq('brand', brand))
    .collect()
  const team: Actor[] = []
  for (const { person, role } of members) {
    if (role === 'viewer') continue
    const user = await db.get(person)
    if (user) team.push({ id: person, name: user.name, role, kind: 'person' })
  }
  return team
}

function agentReview(brand: Brand, agent: Agent, id: string, now: string) {
  const review = brand.reviews.find((r) => r.id === id)
  const work = review?.workId ? brand.work.find((w) => w.id === review.workId) : undefined
  check(!agent.reporter, 'Review unavailable.', 403)
  return {
    ...approvedBrief(latestWorkReviews(brand), agent._id, review, work),
    ...draftCitations({ brand, now }, review?.bookRefs),
  }
}

function authorizeWrite(brand: Brand, agent: Agent, name: string, args: Args) {
  const { brandId, installationId, requestId, settingsVersion, ...payload } = args
  if (Object.hasOwn(proposalTools, name)) return { args, receiptKey: 'proposal:' + requestId }
  if (briefOperations.includes(name)) return { args, receiptKey: 'brief:' + requestId }
  if (name === 'draft_playbook') return { args, receiptKey: 'playbook:' + requestId }
  if (name === 'record_publication') return { args, receiptKey: 'publication:' + requestId }
  if (learningOperations.includes(name)) return { args, receiptKey: 'learning:' + requestId }
  if (name === 'record_signal') return { args, receiptKey: 'signal:' + requestId }
  if (name === 'record_work_result') return { args, receiptKey: 'result:' + requestId }
  if (mediaOperations.includes(name)) return { args, receiptKey: 'media:' + requestId }
  check(
    name === 'record_result' && agent.outcomes && !agent.reporter,
    'Result reporting is not granted.',
    403,
  )
  check(
    args.module === undefined && installationId === undefined && settingsVersion === undefined,
    'Module access unavailable.',
    403,
  )
  return { args, receiptKey: 'result:' + requestId }
}

// Permission edits keep the credential, expiry, activity and identity intact.
// Only the issuing owner can change what a connection can do.
async function editPermissions<T extends { brand: Brand }>(db: Db, d: Args, { read, save }: Storage<T>) {
  const id = db.normalizeId('agents', str(d.id))
  const row = id && (await db.get(id))
  check(row && row.brand === d.brandId && row.expires > Date.now(), 'No matching connection.', 404)
  const person = d.person as Id<'people'>
  const user = await owner(db, person, row.brand)
  check(user && row.person === person, 'Only the owner who connected this agent can edit its access.', 403)
  const group = await connectionGroup(db, row)
  check(group, 'Connection changed. Reconnect this agent.', 409)
  const { primary: agent, peers } = group
  if (d.hash) {
    check(!agent.oauth, 'Reconnect from your MCP client to renew this connection.', 403)
    check(/^[0-9a-f]{64}$/.test(d.hash), 'Invalid token digest.')
    await db.patch(agent._id, { hash: d.hash })
    const selected = await read(db, row.brand)
    context(selected.brand, { id: person, name: user.name, kind: 'person', role: 'owner' }).event(
      'agent.rotated',
      agent.name,
    )
    await save(db, selected)
    return { ok: true }
  }
  const workspace = await read(db, agent.brand)
  const { brand } = workspace
  const ctx = context(brand, { id: person, name: user.name, kind: 'person', role: 'owner' })
  const oauth = !!agent.oauth
  const grant: ScopedGrant = {
    name: agent.name,
    proposals: !!agent.proposals,
    independent: independentAccess(agent),
    briefs: !!agent.briefs,
    outcomes: !!agent.outcomes,
    media: !!agent.media,
    reporter: !!agent.reporter,
    modules: [],
    ...(peers.length && {
      additionalBrands: peers.map((peer) => ({ brandId: peer.brand, access: accessOf(peer) })),
    }),
  }
  // Permission snapshots exclude secrets and last-use timestamps. Concurrent edits invalidate the form.
  const version = JSON.stringify([agent._id, grant, peers.map((p) => p._id)])
  if (!d.update)
    return {
      scoped: true,
      version,
      brandId: agent.brand,
      oauth,
      pairing: true,
      modules: [],
      grant,
    } satisfies PermissionState
  check(d.update.version === version, 'Permissions changed. Reopen this agent and try again.', 409)
  const next: ScopedGrant = d.update.grant
  check(!next.independent || (next.briefs && next.outcomes), 'Full Brain requires briefs and results.')
  check(!next.outcomes || hostedTools.record_result, 'Results are unavailable.', 409)
  if (oauth) {
    const flags = ['proposals', 'independent', 'briefs', 'outcomes', 'media', 'reporter'] as const
    check(
      flags.every((k) => !next[k] || grant[k]) && next.modules.every((key) => grant.modules.includes(key)),
      'Reconnect from the agent to allow more access.',
      403,
    )
  }
  check(!next.reporter && !next.modules.length, 'Choose a valid Brain grant.', 400)
  await syncBrands(db, { read, save }, ctx.actor, agent, peers, next.name, extraBrands(next))
  const work = brand.work.filter((w) => (w.media ? agent.media && !next.media : agent.briefs && !next.briefs))
  releaseAgent({ ...brand, work }, agent._id, ctx.now)
  if (!next.independent) pauseLearning(brand, agent._id)
  const { name, proposals, independent, outcomes, briefs, media, reporter } = next
  await db.patch(agent._id, { name, proposals, independent, outcomes, briefs, media, reporter })
  ctx.event('agent.permissions', name)
  await save(db, workspace)
  return { ok: true }
}

// Called only by the internal workspace mutation. The grant, live membership,
// installation, write and receipt all share a transaction, including on retries.
export async function agentDispatch<T extends { brand: Brand }>(
  mutation: MutationCtx,
  op: string,
  d: Args,
  { read, save }: Storage<T>,
) {
  const { db } = mutation
  if (op === 'agent:safety') {
    const id = db.normalizeId('agents', str(d.id))
    const row = id && (await db.get(id))
    check(row && row.brand === d.brandId && row.expires > Date.now(), 'No matching connection.', 404)
    const user = await owner(db, row.person, row.brand)
    check(user && d.person === row.person, 'Only the issuing owner can change this connection.', 403)
    const input = d as SafetyChange
    check(
      input.action !== 'bookOnly' && input.action !== 'fullAccess',
      'Use Edit permissions for these changes.',
    )
    const group = await connectionGroup(db, row)
    check(group, 'Connection changed. Reconnect this agent.', 409)
    const targets = [group.primary, ...group.peers]
    const patch = changeSafety(row, input)
    let warning: string | undefined
    for (const target of targets) {
      const workspace = await read(db, target.brand)
      const ctx = context(workspace.brand, { id: row.person, name: user.name, kind: 'person', role: 'owner' })
      if (patch.paused) holdAgent(ctx.brand, target._id, ctx.now)
      ctx.event('agent.permissions', controlLabels[input.action] + ' · ' + target.name)
      await db.patch(target._id, patch)
      try {
        await save(db, workspace)
      } catch (e) {
        if (!patch.paused || (e as { status?: number }).status !== 413) throw e
        // A full workspace cannot block an emergency stop. Force a new
        // connection if claims could not be fenced durably.
        await db.patch(target._id, { expires: Date.now() })
        warning = 'Workspace full. Connection expired for safety. Reconnect after freeing space.'
      }
    }
    if (warning) for (const target of targets) await db.patch(target._id, { expires: Date.now() })
    return { ok: true, warning }
  }
  if (op === 'agent:permissions' || op === 'agent:rotate') return editPermissions(db, d, { read, save })
  if (op === 'agent:create' || op === 'agent:revoke') {
    const id = op === 'agent:revoke' ? db.normalizeId('agents', str(d.id)) : null
    const prior = id && (await db.get(id))
    if (op === 'agent:revoke') check(prior, 'No matching connection.', 404)
    const key = prior?.brand ?? str(d.brandId, 'brand', 128)
    const person = d.person as Id<'people'>
    const user = await owner(db, person, key)
    check(user, 'Only brand owners can manage agents.', 403)
    const workspace = await read(db, key)
    const { brand } = workspace
    const ctx = context(brand, { id: person, name: user.name, kind: 'person', role: 'owner' })
    if (prior) {
      const group = await connectionGroup(db, prior, false)
      let skipped = false
      for (const grant of group ? [group.primary, ...group.peers] : [prior]) {
        await db.delete(grant._id)
        const target = grant._id === prior._id ? workspace : await read(db, grant.brand)
        releaseAgent(target.brand, grant._id, ctx.now)
        pauseLearning(target.brand, grant._id)
        context(target.brand, ctx.actor).event('agent.revoked', grant.name)
        try {
          await save(db, target)
        } catch (error) {
          // A full Book must never prevent deletion of the credential.
          if ((error as { status?: number }).status !== 413) throw error
          skipped = true
        }
      }
      return {
        ok: true,
        ...(skipped && {
          warning: 'Token revoked. Workspace full, so the activity and task updates could not be saved.',
        }),
      }
    }
    check(!heldBrand(key), 'Agent access paused by the operator.', 403)
    const name = str(d.name, 'agent name', 80)
    check(/^[0-9a-f]{64}$/.test(d.hash), 'Invalid token digest.')
    const additional = extraBrands(d)
    check(!d.reporter || !additional.length, 'Reporters are limited to one brand.')
    const independent = d.independent === true
    check(
      !independent || (!d.reporter && d.briefs !== false && d.outcomes !== false),
      'Brain access requires briefs and results and cannot be combined with a Social reporter.',
    )
    check(!d.briefs || !d.reporter, 'A results reporter cannot pick up briefs.')
    check(!d.media || !d.reporter, 'A results reporter cannot create media.')
    check(!(independent || d.outcomes) || hostedTools.record_result, 'Result reporting is unavailable.', 409)
    check(Array.isArray(d.modules) && d.modules.length <= moduleKeys.length, 'Invalid module grants.')
    check(!d.reporter, 'Reporter access unavailable.', 403)
    const expires = Date.now() + 90 * 86400000
    await reserve(db, [
      allowance('connections:owner:' + person, 20),
      allowance('connections:day:' + person, 100, 1, 86400000),
    ])
    const agent = await db.insert('agents', {
      ...(d.handoffBlocked && { handoffBlocked: true }),
      brand: key,
      person,
      name,
      hash: d.hash,
      modules: [],
      expires,
      outcomes: independent || d.outcomes === true,
      reporter: d.reporter === true,
      media: d.media === true,
      briefs: independent || d.briefs === true,
      ...(independent && { independent: true }),
      ...(d.proposals && { proposals: true }),
      ...(d.oauth && { oauth: d.oauth }),
    })
    if (additional.length)
      await syncBrands(db, { read, save }, ctx.actor, (await db.get(agent))!, [], name, additional, true)
    ctx.event('agent.connected', name)
    if (d.learning) {
      check(
        d.oauth && independent && ['suggest', 'adapt'].includes(d.learning.mode),
        'Learning requires an approved Full Brain connection.',
        403,
      )
      brand.agents = await activeAgents(db, brand, 'owner')
      learningTools.configure_learning.run(ctx, {
        agentId: agent,
        version: 0,
        policyVersion: d.learning.policyVersion,
        mode: d.learning.mode,
        corrections: d.learning.corrections,
        results: d.learning.results,
        hourlyRequested: true,
      })
    }
    await save(db, workspace)
    return { id: agent, name, expires: new Date(expires).toISOString() }
  }

  const { primary, peers } = await authenticateGroup(db, d.hash)
  const target = op === 'agent:installations' ? d.brandId : d.args?.brandId
  const agent = peers.find((p) => p.brand === target) ?? primary
  const outcomes = !!agent.outcomes && !!hostedTools.record_result
  check(!agent.reporter, 'Result reporting unavailable.', 403)
  if (op === 'agent:auth') {
    const hasModules = false
    const reviews = !!agent.proposals || !!agent.briefs
    return {
      independent: independentAccess(agent) || peers.some(independentAccess),
      hasModules,
      reviews: reviews || peers.some((p) => p.proposals || p.briefs),
      outcomes: outcomes || peers.some((p) => p.outcomes),
      proposals: !!agent.proposals || peers.some((p) => p.proposals),
      reporter: !!agent.reporter,
      media: !!agent.media,
      briefs: !!agent.briefs || peers.some((p) => p.briefs),
    }
  }
  if (op === 'agent:installations') {
    check(d.brandId === undefined || d.brandId === agent.brand, 'Brand unavailable', 403)
    const rows = installations((await read(db, agent.brand)).brand, agent)
    const grants = { ...agent, hasModules: false, reviews: !!agent.proposals || !!agent.briefs }
    return {
      rows,
      ...(peers.length > 0 &&
        d.brandId && { allowed: Object.keys(hostedTools).filter((n) => grantedTool(grants, n)) }),
    }
  }
  const { name, args } = d
  check(op === 'agent:tool' && Object.hasOwn(hostedTools, name), 'Unknown operation', 404)
  const proposal = Object.hasOwn(proposalTools, name)
  const brief = briefOperations.includes(name)
  const media = mediaOperations.includes(name)
  const tool = hostedTools[name]
  const group = agentAction(name, args)
  const principal = { id: agent._id, name: agent.name, kind: 'agent' as const }
  if (name === 'whoami') {
    check(grantedTool(agent, name), 'Not granted.', 403)
    return principal
  }
  if (name !== 'list_brands') check(args.brandId === agent.brand, 'Brand unavailable', 403)
  const workspace = await read(db, agent.brand)
  const { brand } = workspace
  const modules = installations(brand, agent)
  const grants = {
    ...agent,
    hasModules: modules.length > 0,
    reviews: !!agent.proposals || !!agent.briefs,
  }
  check(grantedTool(grants, name), 'Not granted.', 403)
  if (group === 'handoff') {
    check(!agent.handoffBlocked, 'Publishing handoffs are blocked for this connection.', 403)
    // The durable reservation belongs to the draft revision across client sessions.
  }
  if (name === 'record_result' && args.share !== undefined)
    check(independentAccess(agent), 'Sharing requires Brain access.', 403)
  if (name === 'list_brands')
    return Promise.all(
      [primary, ...peers].map(async (grant) => {
        // Extra read-only and proposal grants need only the name, even for a large Book.
        const local =
          grant._id === agent._id
            ? brand
            : independentAccess(grant) || grant.modules.length
              ? (await read(db, grant.brand)).brand
              : undefined
        const info =
          local ??
          (await db
            .query('brands')
            .withIndex('key', (q) => q.eq('key', grant.brand))
            .unique())
        check(info, 'Brand unavailable', 403)
        return {
          id: grant.brand,
          name: info.name,
          ...(independentAccess(grant) &&
            local?.learningAutomation?.agentId === grant._id &&
            local.learningAutomation.hourlyRequested && {
              learning:
                'During onboarding call get_learning_setup to finish the requested hourly checks in this app.',
            }),
          role:
            (local && installations(local, grant).length) ||
            grant.outcomes ||
            grant.briefs ||
            grant.media ||
            grant.proposals
              ? 'editor'
              : 'viewer',
          ...(peers.length > 0 && {
            agentId: grant._id,
            access: accessOf(grant),
          }),
        }
      }),
    )
  if (!agent.lastSuccess || agent.lastSuccess < Date.now() - 15000)
    await db.patch(agent._id, { lastSuccess: Date.now() })
  const ctx = context(brand, { ...principal, role: 'editor' })
  ctx.agentOwnerId = agent.person
  ctx.fullBookAccess = independentAccess(agent) && !!agent.proposals
  ctx.briefModules = modules.map(({ module }) => module)
  const learning = learningOperations.includes(name)
  if (learning) {
    ctx.reviewers = await reviewers(db, brand.id)
    ctx.publicOrigin = d.publicOrigin
    if (!tool.write) return tool.run(ctx, args)
  }
  if (preferenceTools.includes(name)) {
    ctx.reviewers = await reviewers(db, brand.id)
    ctx.publicOrigin = d.publicOrigin
    return tool.run(ctx, args)
  }
  if (name === 'get_asset') {
    const file = tool.run(ctx, args)
    check(
      typeof d.downloadHash === 'string' && /^[a-f0-9]{64}$/.test(d.downloadHash),
      'Missing download ticket.',
    )
    await reserve(db, [allowance('downloads:agent:' + agent._id, 60)])
    const ttl = 15 * 60_000
    await put(
      db,
      'download:' + d.downloadHash,
      { hash: d.hash, agentId: agent._id, brandId: brand.id, assetId: file.id },
      ttl,
    )
    return { ...file, expiresAt: new Date(Date.now() + ttl).toISOString() }
  }
  if (name === 'list_assets' || name === 'get_brand_setup') return tool.run(ctx, args)
  if (name === 'extract_brand_identity') {
    await reserve(db, [
      allowance('website:agent:' + agent._id, 10),
      allowance('website:brand:' + brand.id, 30),
    ])
    return tool.run(ctx, args)
  }
  if (name === 'get_publish_handoff') {
    const result = tool.run(ctx, args)
    if (!result.ready) return result
    const request = 'handoff:' + result.reference
    const issued = await db
      .query('receipts')
      .withIndex('request', (q) => q.eq('brand', brand.id).eq('person', agent._id).eq('request', request))
      .unique()
    if (issued) return uncertainHandoff(result.reference)
    await reserve(db, budgets(group, agent._id, agent.person, agent.brand, args))
    await db.insert('receipts', {
      brand: brand.id,
      person: agent._id,
      request,
      hash: d.commandHash,
      result: JSON.stringify({ issuedAt: ctx.now }),
    })
    return result
  }
  if (
    name === 'search_playbooks' ||
    name === 'read_playbook' ||
    name === 'get_proposal' ||
    name === 'list_my_briefs' ||
    name === 'list_briefs' ||
    name === 'list_media_requests'
  )
    return tool.run(ctx, args)
  if (name === 'list_modules') return modules
  if (name === 'get_review') return agentReview(brand, agent, args.id, ctx.now)
  if (reviewOperations.includes(name)) {
    ctx.reviewers = await reviewers(db, brand.id)
    ctx.publicOrigin = d.publicOrigin
    ctx.reviewGrants = {
      proposals: !!agent.proposals,
      briefs: !!agent.briefs,
      outcomes,
      modules: ctx.briefModules,
    }
    return tool.run(ctx, args)
  }
  if (name === 'list_capabilities')
    return Object.keys(hostedTools).filter(
      (n) =>
        grantedTool(grants, n) && (!hostedTools[n].module || modules.some((m) => m.operations.includes(n))),
    )
  if (!tool.write) {
    const result = await readBook(db, brand, { ...principal, role: 'viewer' }, name, args, agent)
    // Keep the Book projection isolated. A brief worker can also check its
    // own submissions after they leave the pickup queue for human review.
    if (name === 'get_brief' && agent.briefs) result.work = relatedWork(brand, result.task, agent._id)
    return result
  }

  str(args.requestId, 'request ID', 150)
  const { args: command, receiptKey: request } = authorizeWrite(brand, agent, name, args)
  const old = await db
    .query('receipts')
    .withIndex('request', (q) => q.eq('brand', brand.id).eq('person', agent._id).eq('request', request))
    .unique()
  if (old) {
    check(old.hash === d.commandHash, 'Request ID already used', 409)
    const receipt = JSON.parse(old.result)
    if (name === 'draft_playbook') playbookSource(ctx, command)
    if (brief) checkBriefRetry(ctx, receipt.id, name)
    if (learning) checkLearningRetry(ctx, name, receipt)
    if (name === 'record_signal') checkSignalRetry(ctx, command)
    if (name === 'record_result') checkResultRetry(ctx, command)
    if (name === 'record_work_result') checkWorkResultRetry(ctx, command)
    if (media) requireMediaTask(ctx, args.id, receipt.version)
    return receipt
  }
  const effect =
    canCoalesce(name, args) && d.effectHash
      ? 'pending:' + agent._id + ':' + reviewScope(ctx) + ':' + d.effectHash
      : null
  const duplicate = effect && (await ticket(db, effect))
  if (duplicate && pendingReview(brand, agent._id, duplicate)) {
    await db.insert('receipts', {
      brand: brand.id,
      person: agent._id,
      request,
      hash: d.commandHash,
      result: JSON.stringify(duplicate),
    })
    return duplicate
  }
  await reserve(db, budgets(group, agent._id, agent.person, agent.brand, args))
  const verifyQueue = checkQueue(ctx, group)
  if (tool.module) ctx.reviewers = await reviewers(db, brand.id)
  const written = tool.run(ctx, command)
  const result =
    brief || media || proposal || learning || name === 'record_publication'
      ? written
      : { id: written.id, version: written.version, status: written.status }
  const extra = verifyQueue()
  // checkQueue charges extra pending reviews. Applied entries must count too.
  if (name === 'propose_records') {
    const units = command.records.length - 1
    if (units > 0) {
      for (const row of budgets('review', agent._id, agent.person, agent.brand, command)) {
        const pending = extra.find((item) => item.key === row.key)
        if (pending) pending.units = units
        else extra.push({ ...row, units })
      }
    }
  }
  await reserve(db, extra)
  if (effect && pendingReview(brand, agent._id, result)) await put(db, effect, result, 86400000)
  await save(db, workspace)
  await db.insert('receipts', {
    brand: brand.id,
    person: agent._id,
    request,
    hash: d.commandHash,
    result: JSON.stringify(result),
  })
  return result
}
