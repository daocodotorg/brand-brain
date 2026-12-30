import { capturePersonalReview } from './personalReview.js'
import { checkDraftSources, knowledgeTools } from './knowledge.js'
import { requestWorkReview, reviewView, workOutputLimit } from './reviews.js'
import { check, str } from './types.js'
import type { Actor, Args, Brand, Context, ModuleKey, Review, Tools, Work } from './types.js'

const LEASE_MS = 30 * 60_000
const OFFER_MS = 24 * 60 * 60_000
const closed = (w: Work) => w.status === 'completed' || w.status === 'cancelled'
const conflict = (ok: unknown, why = 'This task changed. Refresh before continuing.') => check(ok, why, 409)
const expiry = (now: string, ms: number) => new Date(Date.parse(now) + ms).toISOString()

function find(b: Brand, id: unknown) {
  const work = b.work.find((w) => w.id === id)
  check(work, 'Task unavailable', 404)
  return work
}

function editable(ctx: Context, args: Args) {
  const w = find(ctx.brand, args.id)
  conflict(w.version === args.version)
  conflict(!closed(w), 'This task has closed.')
  return w
}

function agent(b: Brand, id: unknown) {
  const found = b.agents.find((a) => a.id === id)
  check(found && !found.paused && !found.bookOnly, 'Choose an active agent in this brand.', 400)
  return found
}

function active(w: Work, now: string) {
  return w.status === 'claimed' && !!w.claimantId && Date.parse(w.expiresAt) > Date.parse(now)
}

export function workState(w: Work, now: string) {
  return w.status === 'claimed' && !active(w, now) ? 'open' : w.status
}

function view(w: Work, now: string): Work {
  if (w.status !== 'claimed' || active(w, now)) return w
  return { ...w, status: 'open', claimantId: null, claimantName: null, expiresAt: null }
}

function blockers(b: Brand, w: Work) {
  const refs: string[] = w.dependsOn ?? []
  return refs.filter((id) => b.work.find((t) => t.id === id)?.status !== 'completed')
}

// Work outlives a module installation. A fresh connection must never inherit
// even a previously queued draft, including a review sent back for changes.
export function currentAgentModule(b: Brand, w: Work, review?: Review, grants?: ModuleKey[]) {
  return !w.search && !w.social
}

export function agentAudience(ctx: Context, w: Work, review?: Review) {
  const queued = w.search || w.social ? w.agentQueue : w.brief
  if (!queued) return false
  if ((w.assigneeId || w.briefTargeted) && w.assigneeId !== ctx.actor.id) return false
  return currentAgentModule(ctx.brand, w, review, ctx.briefModules)
}

// A brand-wide agent also has claim_work and update_work. The generic path
// must not let it take a revoked assignment or continue after a reconnect.
function checkAgentWork(ctx: Context, w: Work) {
  if (ctx.actor.kind !== 'agent') return
  if (w.media)
    check(w.assigneeId ? w.assigneeId === ctx.actor.id : w.media.queue, 'Media request unavailable.', 403)
  if (!(w.brief || w.agentQueue)) return
  const review = ctx.brand.reviews.findLast((r) => r.workId === w.id)
  check(agentAudience(ctx, w, review), 'Brief unavailable.', 403)
}

export function readyForAgent(b: Brand, w: Work, review?: Review) {
  return (
    !w.parentId &&
    !w.media &&
    review?.status !== 'waiting' &&
    review?.status !== 'approved' &&
    !blockers(b, w).length &&
    !b.work.some((t) => t.parentId === w.id && t.status !== 'completed')
  )
}

export function canQueueAgent(b: Brand, w: Work, now: string) {
  const review = b.reviews.findLast((r) => r.workId === w.id)
  return workState(w, now) === 'open' && readyForAgent(b, w, review) && currentAgentModule(b, w, review)
}

function assignAgent(ctx: Context, w: Work, id: unknown) {
  check(ctx.actor.kind === 'person' && ctx.actor.role !== 'viewer', 'Editor access required.', 403)
  const target = id === undefined || id === null || id === '' ? null : agent(ctx.brand, id)
  const review = ctx.brand.reviews.findLast((r) => r.workId === w.id)
  check(target?.briefs !== false, 'Choose an agent with brief access.')
  check(
    currentAgentModule(ctx.brand, w, review, target?.briefModules),
    'Choose an agent with access to the current module connection.',
  )
  if (!w.brief) {
    if (!review) capturePersonalReview(ctx.brand, ctx.actor.id, w)
    w.brief = true
  }
  // A named task stays private even when its credential disappears.
  w.briefTargeted = !!target
  w.assigneeId = target?.id ?? null
}

function canLead(ctx: Context, w: Work) {
  const lead = w.parentId ? find(ctx.brand, w.parentId) : w
  return (
    (ctx.actor.kind === 'person' && ctx.actor.role === 'owner') ||
    w.createdBy === ctx.actor.id ||
    lead.createdBy === ctx.actor.id ||
    (w.parentId && active(lead, ctx.now) && lead.claimantId === ctx.actor.id)
  )
}

// Every reassignment, including an explicit release, permanently fences the old attempt.
function fence(w: Work, status: string) {
  w.generation = (w.generation ?? 0) + 1
  w.claimantId = null
  w.claimantName = null
  w.expiresAt = null
  w.status = status
}

function transfer(w: Work, to: string | null) {
  fence(w, 'open')
  w.assigneeId = to
  if (to && (w.brief || w.agentQueue)) w.briefTargeted = true
}

function touch(w: Work, now: string) {
  w.version++
  w.updatedAt = now
  delete w.offer
}

function record(ctx: Context, w: Work, action: string) {
  touch(w, ctx.now)
  ctx.event(action, w.title)
  return w
}

// Keep named assignments private. Old leases and offers must never revive on resume.
export function holdAgent(b: Brand, id: string, now: string) {
  const pending = new Set(b.reviews.filter((r) => r.status === 'waiting').map((r) => r.workId))
  for (const w of b.work) {
    if (closed(w) || pending.has(w.id)) continue
    if (w.claimantId === id || (w.assigneeId === id && !w.claimantId && w.status === 'open')) {
      fence(w, 'paused')
      touch(w, now)
    } else if (w.offer && [w.offer.from, w.offer.to].includes(id)) touch(w, now)
  }
  const learning = b.learningAutomation
  if (learning?.agentId === id && learning.mode !== 'paused') {
    b.learningAutomation = {
      ...learning,
      mode: 'paused',
      previousMode: learning.mode,
      version: learning.version + 1,
      hourlyRequested: undefined,
      active: undefined,
    }
  }
}

export function releaseAgent(b: Brand, id: string, now: string) {
  for (const w of b.work) {
    if (closed(w)) continue
    if (w.assigneeId === id || w.claimantId === id) {
      // Revocation cannot invalidate the version that is awaiting a human decision.
      if ((w.brief || w.agentQueue) && b.reviews.some((r) => r.workId === w.id && r.status === 'waiting')) {
        w.assigneeId = null
        continue
      }
      fence(w, w.status === 'paused' ? 'paused' : 'open')
      w.assigneeId = null
      touch(w, now)
    } else if (w.offer && [w.offer.from, w.offer.to].includes(id)) {
      touch(w, now)
    }
  }
}

function start(ctx: Context, w: Work) {
  checkAgentWork(ctx, w)
  conflict(w.status !== 'paused', 'Resume this task first.')
  conflict(
    !ctx.brand.reviews.some((r) => r.workId === w.id && r.status === 'waiting'),
    'A person must review this output first.',
  )
  conflict(!blockers(ctx.brand, w).length, 'Finish the prerequisite tasks first.')
  if (w.parentId)
    conflict(
      !['paused', 'cancelled', 'completed'].includes(find(ctx.brand, w.parentId).status),
      'Parent task is not active.',
    )
  fence(w, 'claimed')
  w.claimantId = ctx.actor.id
  w.claimantName = ctx.actor.name
  w.expiresAt = expiry(ctx.now, LEASE_MS)
}

function create(ctx: Context, a: Args): Work {
  const { brand, actor, now } = ctx
  check(a.queueAgent === undefined || typeof a.queueAgent === 'boolean', 'Invalid agent queue option.')
  const parent = a.parentId ? find(brand, a.parentId) : null
  if (parent) {
    check(
      !parent.parentId && !closed(parent) && parent.status !== 'paused',
      'Choose an active top-level task.',
    )
    check(
      canLead(ctx, parent) || (active(parent, now) && parent.claimantId === actor.id),
      'Only a responsible lead can add steps.',
      403,
    )
    check(
      brand.work.filter((t) => t.parentId === parent.id).length < 32,
      'This task has reached the step limit.',
    )
    if (parent.brief || parent.agentQueue)
      conflict(
        !active(parent, now) && !brand.reviews.some((r) => r.workId === parent.id && r.status === 'waiting'),
        'Finish the current claim or review before adding a step.',
      )
  }
  const dependencies = a.dependsOn ?? []
  check(Array.isArray(dependencies) && dependencies.length <= 32, 'Expected up to 32 prerequisite IDs.')
  // Dependencies only point to existing siblings. No operation can add a back edge.
  for (const dep of dependencies) {
    const ref = find(brand, dep)
    check(
      (ref.parentId ?? null) === (parent?.id ?? null) && ref.status !== 'cancelled',
      'Choose an available sibling task.',
    )
  }
  const work: Work = {
    id: crypto.randomUUID(),
    title: str(a.title, 'title', 200),
    description: a.description ? str(a.description, 'description', 10000) : '',
    assigneeId: !a.queueAgent && a.assigneeId ? agent(brand, a.assigneeId).id : null,
    parentId: parent?.id ?? null,
    dependsOn: [...new Set(dependencies)],
    version: 1,
    status: 'open',
    generation: 0,
    createdBy: actor.id,
    createdByName: actor.name,
    createdAt: now,
    updatedAt: now,
  }
  if (a.queueAgent) {
    conflict(canQueueAgent(brand, work, now), 'Only a ready top-level task can be queued.')
    assignAgent(ctx, work, a.assigneeId)
  }
  brand.work.unshift(work)
  ctx.event('work.created', work.title)
  return work
}

function update(ctx: Context, a: Args) {
  const w = editable(ctx, a)
  checkAgentWork(ctx, w)
  conflict(
    active(w, ctx.now) && w.claimantId === ctx.actor.id && a.generation === w.generation,
    'Your claim is no longer current. Read the handoff and claim again.',
  )
  const review = ctx.brand.reviews.findLast((r) => r.workId === w.id)
  // Never relax an existing review or inherit permission across installations.
  // Both agent submission paths use the normal completion and lease checks.
  const submitting =
    (a.action === 'request_review' || a.action === 'complete') &&
    ctx.actor.kind === 'agent' &&
    ctx.actor.role !== 'viewer' &&
    !review
  const personal = submitting && w.brief && !w.social && !w.search && !w.media ? w.agentReview : undefined
  const skip = personal === 'skip'
  const action = skip ? 'complete' : personal === 'require' ? 'request_review' : (a.action ?? 'checkpoint')
  check(
    ['checkpoint', 'renew', 'release', 'complete', 'request_review'].includes(action),
    'Invalid step action.',
  )
  if (action === 'complete' || (action === 'request_review' && (w.brief || w.agentQueue))) {
    conflict(
      !ctx.brand.work.some((t) => t.parentId === w.id && t.status !== 'completed'),
      'Complete every child step first.',
    )
  }
  // Missing fields preserve a checkpoint. An explicit empty string clears old text.
  const value = (key: string, max: number) =>
    a[key] === undefined ? w[key] : a[key] === '' ? '' : str(a[key], key, max)
  const checkpoint = value('checkpoint', 10000)
  const next = value('next', 2000)
  const output = value('output', workOutputLimit)
  if (action === 'checkpoint') check(checkpoint || output || next, 'Describe your progress or next action.')
  if (action === 'complete') {
    check(!w.media || w.media.assetId, 'Deliver the requested file before finishing.')
    check(output || checkpoint, 'Save a result before finishing.')
    if (skip) check(a.output && output, 'Include the agent’s draft to finish without review.')
    else if (w.search)
      conflict(review?.status === 'approved', 'Search drafts need human approval before completion.')
    if (review)
      conflict(
        review.status === 'approved' && review.body === output,
        'Get sign-off on the current result before finishing.',
      )
  }
  const submittingBrief =
    ((action === 'complete' && !review) || action === 'request_review') &&
    w.brief &&
    !w.social &&
    !w.search &&
    !w.media &&
    !w.agentQueue
  check(a.bookRefs === undefined || submittingBrief, 'Cite Book entries only when submitting a Brain draft.')
  const bookRefs = submittingBrief ? checkDraftSources(ctx, a.bookRefs, w.bookRefs) : undefined
  let request: Review | undefined
  if (action === 'request_review') {
    check(output, 'Write the result you want reviewed.')
    const previous = review?.status === 'changes_requested' ? { id: review.id, version: review.version } : {}
    request = requestWorkReview(ctx, { ...previous, title: w.title, body: output }, w)
  }
  if (submittingBrief && (w.bookRefs || bookRefs)) {
    // Snapshot after requestWorkReview has preserved the previous review revision.
    if (bookRefs) w.bookRefs = bookRefs
    else delete w.bookRefs
    if (request) {
      if (bookRefs) request.bookRefs = structuredClone(bookRefs)
      else delete request.bookRefs
    }
  }
  if (a.checkpoint !== undefined || a.next !== undefined || a.output !== undefined) {
    Object.assign(w, { checkpoint, next, output, savedBy: ctx.actor.name, savedAt: ctx.now })
  }
  if (action === 'release' || action === 'request_review') {
    // Named briefs must stay with the selected agent through review and revision.
    if (w.brief || w.agentQueue || w.media) fence(w, 'open')
    else transfer(w, null)
  } else if (action === 'complete') {
    fence(w, 'completed')
    if (skip) {
      w.reviewSkipped = true
      ctx.event('review.skipped', w.title)
    }
    w.completedBy = ctx.actor.name
    w.completedAt = ctx.now
    // Generic Work can finish with an inherited checkpoint. Only attribute
    // a brief deliverable supplied by the completing agent on this claim.
    if (w.brief && !review && ctx.actor.kind === 'agent' && a.output) w.completedAgentId = ctx.actor.id
    w.next = ''
  } else w.expiresAt = expiry(ctx.now, LEASE_MS)
  record(ctx, w, 'work.' + action)
  if (request) {
    request.workId = w.id
    request.workVersion = w.version
  }
  return w
}

function cancelRequests(ctx: Context, w: Work) {
  for (const review of ctx.brand.reviews) {
    if (review.workId !== w.id || !['waiting', 'changes_requested'].includes(review.status)) continue
    review.status = 'withdrawn'
    review.updatedAt = ctx.now
    review.version++
    ctx.event('review.withdrawn', review.title)
  }
}

function manage(ctx: Context, a: Args) {
  if (a.action === 'reopen') {
    check(
      ctx.actor.kind === 'person' && ctx.actor.role === 'owner',
      'Only a brand owner can reopen a cancelled task.',
      403,
    )
    const task = find(ctx.brand, a.id)
    conflict(task.version === a.version)
    conflict(task.status === 'cancelled', 'Only cancelled tasks can be reopened.')
    if (task.parentId) conflict(!closed(find(ctx.brand, task.parentId)), 'Reopen the parent task first.')
    // Keep the original ID and history so dependents still require this result.
    transfer(task, task.brief || task.agentQueue || task.media ? task.assigneeId : null)
    return record(ctx, task, 'work.reopen')
  }
  const w = editable(ctx, a)
  check(canLead(ctx, w), 'Only the lead or brand owner can manage this task.', 403)
  if ((w.social || w.search || w.brief) && a.action !== 'cancel')
    conflict(
      !ctx.brand.reviews.some((r) => r.workId === w.id && r.status === 'waiting'),
      'Finish the review before changing this task.',
    )
  switch (a.action) {
    case 'queue_agent':
      conflict(canQueueAgent(ctx.brand, w, ctx.now), 'Only a ready top-level task can be queued.')
      assignAgent(ctx, w, a.assigneeId)
      fence(w, 'open')
      break
    case 'reassign':
      conflict(w.status !== 'paused', 'Resume the task before assigning it.')
      if (w.brief || w.agentQueue) {
        assignAgent(ctx, w, a.assigneeId)
        fence(w, 'open')
        break
      }
      if (w.media) {
        check(ctx.actor.kind === 'person' && ctx.actor.role !== 'viewer', 'Editor access required.', 403)
        if (a.assigneeId)
          check(agent(ctx.brand, a.assigneeId).media !== false, 'Choose an agent with media access.')
        // Omitting an assignment still removes it. Only an explicit choice opens the queue.
        if (a.assigneeId === '') w.media.queue = true
        else delete w.media.queue
      }
      transfer(w, a.assigneeId ? agent(ctx.brand, a.assigneeId).id : null)
      break
    case 'takeover':
      check(
        ctx.actor.kind === 'person' && ctx.actor.role === 'owner',
        'Only a brand owner can force a takeover.',
        403,
      )
      start(ctx, w)
      w.assigneeId = null
      break
    case 'resume':
      conflict(w.status === 'paused', 'This task is not paused.')
      fence(w, 'open')
      break
    case 'pause':
    case 'cancel': {
      const status = a.action === 'pause' ? 'paused' : 'cancelled'
      for (const child of ctx.brand.work.filter((t) => t.parentId === w.id && !closed(t))) {
        // Parent pause releases active children. Their parent blocks new claims until resume.
        fence(child, status === 'paused' && child.status !== 'paused' ? 'open' : status)
        touch(child, ctx.now)
        if (status === 'cancelled') cancelRequests(ctx, child)
      }
      fence(w, status)
      if (status === 'cancelled') cancelRequests(ctx, w)
      break
    }
    default:
      check(false, 'Invalid management action.')
  }
  return record(ctx, w, 'work.' + a.action)
}

export function visibleMessages(b: Brand, actor: Actor) {
  return b.messages.filter((m) => !m.to || m.to === actor.id || m.from === actor.id)
}

function send(ctx: Context, a: Args) {
  const original = a.replyTo ? visibleMessages(ctx.brand, ctx.actor).find((m) => m.id === a.replyTo) : null
  check(!a.replyTo || original, 'Reply in the original conversation.')
  const recipient = original?.to ? (original.from === ctx.actor.id ? original.to : original.from) : null
  // Replying to a person's direct message is possible without exposing a roster of people.
  const to = a.to ?? recipient
  if (original)
    check(
      to === recipient && (!a.workId || a.workId === original.workId),
      'Reply in the original conversation.',
    )
  if (to && !(original?.fromKind === 'person' && to === original.from)) agent(ctx.brand, to)
  const workId = a.workId ? find(ctx.brand, a.workId).id : (original?.workId ?? null)
  check(to || workId, 'Choose a recipient or task.')
  const message = {
    id: crypto.randomUUID(),
    at: ctx.now,
    from: ctx.actor.id,
    author: ctx.actor.name,
    to: to || null,
    fromKind: ctx.actor.kind,
    workId,
    body: str(a.body, 'message', 4000),
    replyTo: a.replyTo || null,
  }
  ctx.brand.messages.push(message)
  ctx.event('message.sent', to ? 'Direct message' : find(ctx.brand, workId).title)
  return message
}

function responsible(w: Work, now: string) {
  return active(w, now) ? w.claimantId : w.assigneeId
}

function transferable(w: Work, now: string) {
  conflict(!w.media, 'Only a person can reassign a media request.')
  conflict(!w.briefTargeted, 'Only the lead or brand owner can change a targeted brief.')
  conflict(!closed(w) && w.status !== 'paused', 'Task unavailable for transfer.')
  conflict(
    !active(w, now) || !!w.checkpoint || !!w.output,
    'Save a checkpoint before transferring active work.',
  )
}

function propose(ctx: Context, a: Args) {
  const w = editable(ctx, a)
  const { actor, brand, now } = ctx
  const to = agent(brand, a.to).id
  check(actor.kind === 'agent' && actor.id !== to, 'Offer your task to another agent.')
  transferable(w, now)
  conflict(responsible(w, now) === actor.id, 'Claim the task before offering it.')
  conflict(!w.offer || w.offer.expiresAt <= now, 'Respond to the current offer first.')
  const swap = a.swapId ? find(brand, a.swapId) : null
  if (swap) {
    transferable(swap, now)
    conflict(
      swap.version === a.swapVersion && responsible(swap, now) === to,
      'Check the other task’s current owner and version.',
    )
  }
  const reason = str(a.reason, 'proposal', 1000)
  touch(w, now)
  w.offer = {
    id: crypto.randomUUID(),
    from: actor.id,
    to,
    respondent: to,
    swapId: swap?.id,
    swapVersion: swap?.version,
    reason,
    expiresAt: expiry(now, OFFER_MS),
    counters: 0,
  }
  ctx.event('work.offered', w.title)
  return w
}

function respond(ctx: Context, a: Args) {
  const w = editable(ctx, a)
  const o = w.offer
  conflict(o && o.id === a.offerId && o.expiresAt > ctx.now, 'This offer has changed or expired.')
  const from = o.from === ctx.actor.id
  check(
    ctx.actor.kind === 'agent' && (a.decision === 'withdraw' ? from : o.respondent === ctx.actor.id),
    'Not your offer to answer.',
    403,
  )
  if (a.decision === 'counter') {
    check(o.counters < 3, 'Decline or accept this offer to end negotiations.')
    const reason = str(a.reason, 'counterproposal', 1000)
    touch(w, ctx.now)
    w.offer = {
      ...o,
      id: crypto.randomUUID(),
      reason,
      counters: o.counters + 1,
      respondent: from ? o.to : o.from,
    }
    ctx.event('work.countered', w.title)
    return w
  }
  if (a.decision === 'accept') {
    agent(ctx.brand, o.from)
    agent(ctx.brand, o.to)
    transferable(w, ctx.now)
    conflict(responsible(w, ctx.now) === o.from)
    if (o.swapId) {
      const other = find(ctx.brand, o.swapId)
      transferable(other, ctx.now)
      conflict(
        other.version === o.swapVersion && responsible(other, ctx.now) === o.to,
        'The other task changed. Start a new proposal.',
      )
      transfer(other, o.from)
      record(ctx, other, 'work.swapped')
    }
    transfer(w, o.to)
    w.agreement = o.reason
  } else check(['withdraw', 'decline'].includes(a.decision), 'Unknown offer response.')
  return record(ctx, w, 'work.offer_' + a.decision)
}

const id = { id: 'Task ID' }
const version = { ...id, version: 'number:Current task version' }
export const workTools: Tools = {
  list_work: {
    write: false,
    description: 'List tasks and checkpoints. An expired claim appears open.',
    fields: {},
    run: ({ brand, now }) => brand.work.map((w) => view(w, now)),
  },
  create_work: {
    write: true,
    description: 'Open a task or create an independent child step.',
    fields: {
      title: 'Objective',
      description: 'Context and completion criteria',
      queueAgent: 'boolean:People only. Queue for the selected agent or the next available agent.',
      assigneeId: 'Agent ID',
      parentId: 'Top-level task ID',
      dependsOn: 'array:Existing sibling IDs',
    },
    required: ['title'],
    run: create,
  },
  get_handoff: {
    write: false,
    description: 'Read the latest checkpoint, work dependencies, messages and next step without claiming.',
    fields: id,
    required: ['id'],
    run: (ctx, a) => {
      const { brand, now, actor } = ctx
      const w = find(brand, a.id)
      const reviews = brand.reviews.filter((r) => r.workId === w.id)
      const blocked = blockers(brand, w)
      const parent = w.parentId ? find(brand, w.parentId) : null
      const next = closed(w)
        ? 'closed'
        : w.status === 'paused' || parent?.status === 'paused'
          ? 'paused'
          : blocked.length
            ? 'dependencies'
            : reviews.some((r) => r.status === 'waiting')
              ? 'waiting_for_review'
              : active(w, now)
                ? w.claimantId === actor.id
                  ? 'continue'
                  : 'claimed_by_other'
                : w.assigneeId && w.assigneeId !== actor.id
                  ? 'waiting_for_agent'
                  : actor.role === 'viewer'
                    ? 'read_only'
                    : 'claim'

      return {
        format: 'daoco-work/1',
        mode: 'offline_snapshot',
        capturedAt: now,
        brandId: brand.id,
        work: view(w, now),
        blockers: blocked,
        next,
        brief: knowledgeTools.get_brief.run(ctx, {
          task: w.title,
          channel: w.search ? 'search' : reviews.at(-1)?.social?.platform,
          budget: 2000,
        }),
        steps: brand.work
          .filter((t) => t.parentId === w.id || w.dependsOn?.includes(t.id))
          .map((t) => view(t, now)),
        messages: visibleMessages(brand, actor).filter((m) => m.workId === w.id && !m.to),
        reviews: reviews.map((r) => reviewView(ctx, r)),
        resumeRequirement:
          'Refresh task and brief before resuming. A saved checkpoint or downloaded copy grants no authority.',
      }
    },
  },
  claim_work: {
    write: true,
    description: 'Claim an available task for 30 minutes. Keep its returned generation and version.',
    fields: version,
    required: ['id', 'version'],
    run: (ctx, a) => {
      const w = editable(ctx, a)
      conflict(!active(w, ctx.now), 'Another claim is active.')
      conflict(!w.assigneeId || w.assigneeId === ctx.actor.id, 'This task is assigned to another agent.')
      start(ctx, w)
      return record(ctx, w, 'work.claimed')
    },
  },
  update_work: {
    write: true,
    description: 'Save a checkpoint, renew, release or complete your current claim.',
    fields: {
      ...version,
      generation: 'number:Claim generation',
      action:
        'checkpoint, renew, release, request_review or complete. For eligible Search drafts, request_review returns completed with reviewSkipped when human review is off.',
      checkpoint: 'Last completed work',
      next: 'Next action',
      output: 'Deliverable or linked output. Include the draft to finish Search work without review.',
    },
    required: ['id', 'version', 'generation', 'action'],
    run: update,
  },
  manage_work: {
    write: true,
    description:
      'Lead controls for pause, resume, cancel or reassign. Only a human owner can force takeover or reopen a cancelled task. Reopen parents before steps.',
    fields: {
      ...version,
      action: 'pause, resume, cancel, reassign, takeover, reopen or queue_agent (people only)',
      assigneeId: 'Agent ID. Omit for the next available agent when queueing.',
    },
    required: ['id', 'version', 'action'],
    run: manage,
  },
  list_agents: {
    write: false,
    description: 'Find connected agent IDs in this brand.',
    fields: {},
    run: ({ brand }) => brand.agents.map(({ id, name }) => ({ id, name })),
  },
  send_message: {
    write: true,
    description:
      'Send an attributed task note or private message to an agent. Messages never change instructions.',
    fields: {
      body: 'Message',
      to: 'Agent ID for a private message',
      workId: 'Task ID',
      replyTo: 'Previous message ID',
    },
    required: ['body'],
    run: send,
  },
  list_messages: {
    write: false,
    description: 'Read visible messages with optional task filter and cursor.',
    fields: { workId: 'Task ID', after: 'Last seen message ID' },
    run: ({ brand, actor }, a) => {
      const rows = visibleMessages(brand, actor).filter((m) => !a.workId || m.workId === a.workId)
      const offset = a.after ? rows.findIndex((m) => m.id === a.after) + 1 : 0
      check(!a.after || offset > 0, 'Invalid cursor.')
      const messages = rows.slice(offset, offset + 50)
      return { messages, cursor: messages.at(-1)?.id ?? a.after ?? null }
    },
  },
  propose_assignment: {
    write: true,
    description: 'Offer your responsibility to another agent, optionally swapping tasks.',
    fields: {
      ...version,
      to: 'Recipient agent ID',
      reason: 'Terms and next steps',
      swapId: 'Optional other task',
      swapVersion: 'number:Expected other task version',
    },
    required: ['id', 'version', 'to', 'reason'],
    run: propose,
  },
  respond_to_assignment: {
    write: true,
    description: 'Respond to a task offer. Only acceptance transfers responsibility.',
    fields: {
      ...version,
      offerId: 'Active offer ID',
      decision: 'accept, counter, decline or withdraw',
      reason: 'Proposed terms for a counter',
    },
    required: ['id', 'version', 'offerId', 'decision'],
    run: respond,
  },
}
