import {
  uncertainHandoff,
  agentAction,
  bookTools,
  budgets,
  reviewScope,
  canCoalesce,
  checkQueue,
  pendingReview,
} from '../domain/agentSafety'
import { bookResult, localScale, reserve } from './agentSafety'
import { NeedsExclusiveEdit, readBrand, type Projection } from './brandStore'
import { playbookSource } from '../domain/playbooks.js'
import { checkBriefRetry } from '../domain/briefs.js'
import { checkLearningRetry, learningOperations } from '../domain/learningQueue.js'
import { checkResultRetry, checkWorkResultRetry } from '../domain/outcomes.js'
import { requireMediaTask } from '../domain/mediaRequests.js'
import { checkDecisionRetry, reviewTools } from '../domain/reviews'
import { check, str, type Args } from '../domain/types'
import { context, tools, agentTools } from './catalog'
export { context, tools, agentTools }
import { sql, authenticate, brandsFor, reviewersFor, scope, persist, digest, insert, empty } from './db'

export function commandDigest(name: string, args: Args) {
  return digest(
    JSON.stringify([name, args], (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
    ),
  )
}

function projection(name: string, args: Args): Projection {
  switch (name) {
    case 'get_context':
      return { kind: 'context' }
    case 'get_brief':
      return { kind: 'brief' }
    case 'get_activity':
      if (!args.before || typeof args.before === 'string') return { kind: 'activity', before: args.before }
      break
    case 'record_signal':
      return {
        kind: 'signal',
        source: str(args.source, 'source', 2000),
        externalId:
          args.externalId == null || args.externalId === '' ? '' : str(args.externalId, 'externalId', 300),
      }
    case 'start_brief':
      return { kind: 'newWork' }
    case 'queue_brief':
      return {
        kind: 'newWork',
        assigneeId: typeof args.assigneeId === 'string' ? args.assigneeId : undefined,
      }
    case 'list_my_briefs':
    case 'list_briefs':
      // An exact ID also needs its prerequisites and children.
      return typeof args.id === 'string'
        ? { kind: 'work', id: name === 'list_my_briefs' ? args.id.trim() : args.id }
        : { kind: 'queue' }
    case 'claim_brief':
    case 'update_brief':
      if (typeof args.id === 'string' && args.action !== 'request_review')
        return { kind: 'work', id: args.id }
  }
  // Tool commands only append to the activity feed. Export and owner views still load it.
  return { kind: 'command' }
}

export async function invoke(req: Request, name: string, args: Args) {
  try {
    return await invokeOnce(req, name, args, false)
  } catch (error) {
    // No effects escaped the rolled-back transaction. Recheck auth, version,
    // claim and receipt under the exclusive lock when a personal rule required review.
    if (!(error instanceof NeedsExclusiveEdit)) throw error
    return invokeOnce(req, name, args, true)
  }
}

async function invokeOnce(req: Request, name: string, args: Args, exclusive: boolean) {
  check(args && typeof args === 'object' && !Array.isArray(args), 'Expected object')
  return sql.begin(async (tx) => {
    const p = await authenticate(tx, req)
    check(Object.hasOwn(tools, name), 'Unknown operation', 404)
    check(p.kind === 'person' || Object.hasOwn(agentTools, name), 'Only a person may do this', 403)
    if (name === 'whoami') return { id: p.id, name: p.name, kind: p.kind }
    if (name === 'list_brands') return brandsFor(tx, p)
    if (name === 'create_brand') return insert(tx, p.id, empty(args.name))
    const tool = tools[name]
    const group = p.kind === 'agent' ? agentAction(name, args) : null
    check(!p.bookOnly || (group === 'book' && !tool.write), 'Book read access only.', 403)
    check(
      group !== 'handoff' || !p.handoffBlocked,
      'Publishing handoffs are blocked for this connection.',
      403,
    )
    const request = tool.write && args.requestId ? str(args.requestId, 'request ID', 150) : null
    const view: Projection = exclusive ? { kind: 'command' } : projection(name, args)
    const { brand, actor, edit } = await scope(
      tx,
      p,
      str(args.brandId, 'brandId', 128),
      tool.write || group === 'handoff',
      view,
      request,
    )
    // Focused brief queries skip the Book. A cited draft needs the whole Book
    // in the same snapshot to check its revision and any conflicting records.
    if (
      (view.kind === 'work' || view.kind === 'queue') &&
      (name === 'list_briefs' ||
        (name === 'list_my_briefs' && view.kind === 'work') ||
        (name === 'update_brief' && args.action === 'complete')) &&
      (args.bookRefs?.length ||
        brand.work.some((w) => w.bookRefs?.length) ||
        brand.reviews.some((r) => r.bookRefs?.length && (view.kind !== 'work' || r.workId === view.id)))
    )
      throw new NeedsExclusiveEdit()
    if (args.expectedActorId !== undefined)
      check(args.expectedActorId === actor.id, 'Your account changed. Reopen the settings link.', 403)
    if (p.kind === 'agent')
      await tx`update grants set last_success=now() where brand=${brand.id} and agent=${p.id} and (last_success is null or last_success<now()-interval '15 seconds')`
    const preferences = ['get_review_settings', 'prepare_review_settings', 'prepare_identity']
    const needsReviewers = [
      ...preferences,
      ...learningOperations,
      'propose_learning',
      'set_review_policy',
      'decide_review',
      'edit_review',
      'list_reviews',
      'get_review',
      'list_my_reviews',
      'get_review_handoff',
      'record_result',
      'get_handoff',
    ].includes(name)
    const ctx = context(brand, actor, needsReviewers ? await reviewersFor(tx, brand.id) : undefined)
    if (p.kind === 'agent') ctx.agentOwnerId = p.person
    if (
      name === 'list_my_reviews' ||
      name === 'get_review_handoff' ||
      preferences.includes(name) ||
      name === 'get_learning_setup' ||
      name === 'update_learning_task'
    )
      ctx.publicOrigin = new URL(process.env.PUBLIC_ORIGIN || req.url).origin
    const input = request ? commandDigest(name, args) : ''
    if (request) {
      const [old] =
        await tx`select input,body from receipts where brand=${brand.id} and actor=${actor.id} and request=${request}`
      if (old) {
        check(old.input === input, 'Request ID already used', 409)
        if (name === 'decide_review') checkDecisionRetry(ctx, args)
        if (name === 'draft_playbook') playbookSource(ctx, args)
        if (learningOperations.includes(name)) checkLearningRetry(ctx, name, old.body)
        if (name === 'start_brief') {
          const original = await readBrand(tx, brand.id, { kind: 'work', id: old.body.id })
          check(original, 'Brief unavailable.', 403)
          checkBriefRetry({ ...ctx, brand: original }, old.body.id, name)
        }
        if (name === 'claim_brief' || name === 'update_brief') checkBriefRetry(ctx, args.id)
        if (name === 'claim_media_request') requireMediaTask(ctx, args.id, old.body.version)
        if (name === 'record_result') checkResultRetry(ctx, args)
        if (name === 'record_work_result') checkWorkResultRetry(ctx, args)
        return old.body
      }
    }
    if (group === 'handoff') {
      const result = tool.run(ctx, args)
      if (!result.ready) return result
      const inserted = await tx`insert into receipts(brand,actor,request,input,body)
         values(${brand.id},${'handoff:' + actor.id},${result.reference},${commandDigest(name, args)},${tx.json({ issuedAt: ctx.now })})
         on conflict do nothing returning request`
      if (!inserted.length) return uncertainHandoff(result.reference)
      await reserve(tx, budgets(group, actor.id, p.person, brand.id, args, localScale()))
      return result
    }
    if (p.bookOnly) {
      if (name === 'list_capabilities') return bookTools
      return bookResult(ctx, name, args, tool.run)
    }
    const { requestId: _requestId, ...effectArgs } = args
    const effect =
      group && canCoalesce(name, args)
        ? commandDigest(name, {
            actor: actor.id,
            brand: brand.id,
            policy: reviewScope(ctx),
            args: effectArgs,
          })
        : null
    let duplicate
    if (effect) {
      const [prior] =
        await tx`select review as id,version from agent_pending where effect=${effect} and expires>now()`
      if (pendingReview(brand, actor.id, prior)) duplicate = brand.reviews.find((r) => r.id === prior.id)
    }
    if (group && !duplicate)
      await reserve(tx, budgets(group, actor.id, p.person, brand.id, args, localScale()))
    const verifyQueue = group && tool.write && !duplicate ? checkQueue(ctx, group, localScale()) : undefined
    const result =
      duplicate ??
      (name === 'save_record' && actor.kind === 'agent'
        ? reviewTools.request_review.run(ctx, { title: args.title, body: args.body, record: args })
        : tool.run(ctx, args))
    if (tool.write) {
      if (verifyQueue) await reserve(tx, verifyQueue())
      if (effect && !duplicate && pendingReview(brand, actor.id, result))
        await tx`insert into agent_pending values(${effect},${result.id},${result.version},now()+interval '1 day')
           on conflict(effect) do update set review=excluded.review,version=excluded.version,expires=excluded.expires`
      if (!duplicate) await persist(tx, brand, { edit })
      if (request)
        await tx`insert into receipts values(${brand.id},${actor.id},${request},${input},${tx.json(result ?? null)})`
    }
    return result
  })
}
