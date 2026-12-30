import { autonomy } from './personalReview.js'
import { latestWorkReviews } from './modules.js'
import { currentStage, reviewStages } from './moduleSettings.js'
import { builtInSections, bookSections, type Section } from './book.js'
import type {
  Actor,
  ApprovalProgress,
  Args,
  Brand,
  Context,
  Entry,
  Learning,
  Review,
  Tools,
  Work,
} from './types.js'
import { check, str } from './types.js'
import {
  archiveRecord,
  currentRecords,
  categoryName,
  currentCitation,
  draftCitations,
  draftSourceIssue,
  isArchived,
  saveRecord,
} from './knowledge.js'
import { learningIssue } from './learning.js'

export const sections = builtInSections
export type { Section }
/** ask: hold for a person. notify: apply, leave a receipt in Reviews. activity: apply, Activity only. blocked: refuse. */
export const rules = ['ask', 'notify', 'activity', 'blocked'] as const
export type Rule = (typeof rules)[number]
export type Approvals = 'one' | 'all' | number
export interface ReviewPolicy {
  version: number
  default: Rule
  sections: Partial<Record<Section, Rule>>
  approver: 'owner' | 'editor'
  approvals?: Approvals
  history: {
    at: string
    actor: Actor
    version: number
    default: Rule
    sections: Partial<Record<Section, Rule>>
    approver: 'owner' | 'editor'
    approvals?: Approvals
  }[]
}
const decisions = ['approved', 'changes_requested', 'declined'] as const
export const workOutputLimit = 20_000
const strictness: Rule[] = ['activity', 'notify', 'ask', 'blocked']
const recordFields = [
  'id',
  'baseVersion',
  'section',
  'title',
  'body',
  'source',
  'key',
  'tags',
  'effectiveFrom',
] as const

/** Every brand starts with a person deciding each agent change. */
export function getReviewPolicy(brand: Brand): ReviewPolicy {
  return (
    brand.settings.reviewPolicy ?? {
      version: 0,
      default: 'ask',
      sections: {},
      approver: 'editor',
      approvals: 'one',
      history: [],
    }
  )
}

/** The strictest rule wins, so moving a record between sections cannot sidestep its current rule. */
export function resolveRule(policy: ReviewPolicy, ...touched: Section[]): Rule {
  return touched
    .map((s) => policy.sections[s] ?? policy.default)
    .reduce((a, b) => (strictness.indexOf(a) >= strictness.indexOf(b) ? a : b))
}

function recordRule(policy: ReviewPolicy, record: Args, entry?: Entry) {
  return resolveRule(policy, record.section, ...(entry ? [entry.section] : []))
}

function findReview(brand: Brand, id: unknown): Review {
  const review = brand.reviews.find((r) => r.id === id)
  check(review, 'Review not found', 404)
  return review
}

function requireContributor(actor: Actor) {
  check(actor.role === 'owner' || actor.role === 'editor', 'You have view-only access to this brand', 403)
}

export function requireDecisionMaker({ brand, actor, reviewers }: Context, action: 'edit' | 'decide') {
  check(actor.kind === 'person', `Only a person can ${action} a review`, 403)
  if (reviewers)
    check(
      reviewers.some((r) => r.kind === 'person' && r.id === actor.id && r.role === actor.role),
      'Review access changed',
      403,
    )
  const { approver } = getReviewPolicy(brand)
  check(
    actor.role === 'owner' || (actor.role === 'editor' && approver === 'editor'),
    approver === 'owner'
      ? `Only the brand owner can ${action} reviews`
      : `You need editor access to ${action} reviews`,
    403,
  )
}

/** Copy only the fields a reviewer is shown. Nothing hidden can ride along with an approval. */
export function cleanRecord(value: unknown): Args {
  let input = value
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input)
    } catch {
      check(false, 'Invalid record: expected a JSON object')
    }
  }
  check(input && typeof input === 'object' && !Array.isArray(input), 'Invalid record')
  const source = input as Args
  check(
    source.archiveAt === undefined && source.newSection === undefined,
    'Only a person saving a record directly can create a section or schedule archiving',
    403,
  )
  const record: Args = {}
  for (const key of recordFields)
    if (source[key] !== undefined && source[key] !== null) record[key] = structuredClone(source[key])
  if (source.category !== undefined) record.category = categoryName(source.category)
  return record
}

/** Save against a throwaway copy, so a reviewer never receives a proposal that cannot be saved. */
function rehearse(ctx: Context, record: Args, entry?: Entry) {
  const brand = { ...ctx.brand, entries: entry ? [structuredClone(entry)] : [] }
  const result = saveRecord({ ...ctx, brand, event: () => {} }, structuredClone(record))
  check(
    result.status !== 'unchanged',
    'This proposal matches the current record, so there is nothing to review',
  )
}

function checkBase(brand: Brand, record: Args): Entry | undefined {
  if (record.id === undefined) return undefined
  const entry = brand.entries.find((e) => e.id === record.id)
  check(entry, 'The record this change is based on no longer exists', 404)
  check(Number.isInteger(record.baseVersion), 'baseVersion is required when changing an existing record')
  check(
    entry.version === record.baseVersion,
    `This record changed since the proposal was written (now version ${entry.version}, proposal used version ${record.baseVersion}). Send it back for an updated version.`,
    409,
  )
  return entry
}

function snapshot(entry?: Entry) {
  if (!entry) return undefined
  return structuredClone({
    id: entry.id,
    section: entry.section,
    category: entry.category,
    title: entry.title,
    body: entry.body,
    version: entry.version,
    source: entry.source,
    key: entry.key,
    tags: entry.tags,
    effectiveFrom: entry.effectiveFrom,
  })
}

function revise(
  ctx: Context,
  review: Review,
  proposal: { title?: string; body?: string; record?: Args; previous?: Args },
) {
  const { version, title, body, record, previous, submittedBy, updatedAt } = review
  review.revisions.push(
    structuredClone({
      version,
      title,
      body,
      record,
      previous,
      submittedBy,
      at: updatedAt,
      ...(review.bookRefs && { bookRefs: review.bookRefs }),
    }),
  )
  Object.assign(review, proposal, {
    submittedBy: { ...ctx.actor },
    updatedAt: ctx.now,
    status: 'waiting',
    version: version + 1,
  })
}

export function importedReview(brand: Brand, review: Review) {
  const task = review.workId ? brand.work.find((item) => item.id === review.workId) : undefined
  return !!(review.social || review.searchStages || task?.social || task?.search)
}
function requireActiveReview(brand: Brand, review: Review) {
  check(
    !importedReview(brand, review),
    'Imported reviews are read-only. Open the original workspace to make changes.',
    409,
  )
}
export function requestBookProposal(ctx: Context, args: Args) {
  return requestReview(ctx, args, undefined, 'require')
}

// Only the learning queue can supply a checked basis and opt into a policy-driven write.
export function requestAgentLearning(ctx: Context, args: Args, learning: Learning, adapt: boolean) {
  const policy = getReviewPolicy(ctx.brand)
  const direct =
    adapt &&
    learning.scope !== 'brand' &&
    !args.id &&
    (policy.approvals ?? 'one') === 'one' &&
    !ctx.brand.entries.some(
      (e) => e.section === 'guidelines' && e.title.trim().toLowerCase() === args.title.toLowerCase(),
    )
  return requestReview(ctx, args, undefined, direct ? undefined : 'require', learning)
}

function requestReview(
  ctx: Context,
  args: Args,
  workId?: string,
  mode?: 'require' | 'skip' | 'archive',
  learning?: Learning,
) {
  const archive = mode === 'archive'
  const requireReview = mode === 'require' || archive
  const skip = mode === 'skip'

  const { brand, actor, now } = ctx
  requireContributor(actor)
  const title = str(args.title, 'title', 200)
  const body = str(args.body, 'body', 100_000)
  const record =
    args.record === undefined || args.record === null || args.record === ''
      ? undefined
      : cleanRecord(args.record)
  const entry = record && checkBase(brand, record)
  // Anyone who can submit may propose a locked change for the owner to review.
  if (archive && record) record.archive = true
  else if (record) rehearse(ctx, record, entry && { ...entry, locked: false })
  const policy = getReviewPolicy(brand)
  const policyRule = record && actor.kind === 'agent' ? recordRule(policy, record, entry) : 'ask'
  // An agent cannot silently replace the instruction a person drew from evidence.
  const rule: Rule =
    policyRule === 'blocked'
      ? 'blocked'
      : entry?.locked || entry?.scope || requireReview
        ? 'ask'
        : record && !learning && actor.kind === 'agent' && autonomy(brand).enabled
          ? 'activity'
          : policyRule
  check(rule !== 'blocked', `This brand does not allow agents to change ${record?.section}`, 403)

  if (args.id) {
    const review = findReview(brand, args.id)
    check(
      !review.learning || (requireReview && (actor.kind === 'person' || !!learning)),
      'Revise this guideline from the learning review.',
      403,
    )
    check(
      review.version === args.version,
      `This review is now version ${review.version}. Read it again before resubmitting.`,
      409,
    )
    check(
      review.status === 'waiting' || review.status === 'changes_requested',
      `This review is already ${review.status}`,
      409,
    )
    check(
      review.status === 'changes_requested' || review.submittedBy.id === actor.id,
      'Only the submitter can revise a review that is still waiting',
      403,
    )
    const work = review.workId ? brand.work.find((w) => w.id === review.workId) : undefined
    if (work?.brief) check(review.workId === workId, 'Submit the revision through its claimed brief.', 409)
    requireActiveReview(brand, review)
    // Feedback on one record must not turn into a change to a different one.
    check(
      !!review.record === !!record &&
        review.record?.id === record?.id &&
        !!review.record?.archive === archive,
      'A revision must change the same record',
    )
    // Once held, always decided by a person, even if the rule has since been relaxed.
    revise(ctx, review, {
      title,
      body,
      record,
      previous: snapshot(entry),
    })
    ctx.event('review.revised', title)
    return review
  }

  const review: Review = {
    ...(learning && { learning }),
    id: crypto.randomUUID(),
    title,
    body,
    record,
    previous: snapshot(entry),
    status: skip ? 'skipped' : 'waiting',
    version: 1,
    kind: record ? 'knowledge' : 'content',
    submittedBy: { ...actor },
    createdAt: now,
    updatedAt: now,
    rule: skip ? 'skip' : rule,
    locked: Boolean(entry?.locked),
    policyVersion: policy.version,
    decisions: [],
    revisions: [],
  }
  if (rule === 'notify' || rule === 'activity') {
    const saved = saveRecord(
      ctx,
      record!,
      learning ? { reviewId: review.id, learning } : rule === 'notify' ? { reviewId: review.id } : {},
    )
    ctx.event(
      'review.automatic',
      `${title}: applied under the "${rule}" rule, policy version ${policy.version}`,
    )
    Object.assign(review, { status: 'applied', resultId: saved.id, resultVersion: saved.version })
    if (rule === 'notify' || learning) brand.reviews.push(review)
    return review
  }
  brand.reviews.push(review)
  ctx.event(skip ? 'review.skipped' : 'review.requested', title)
  return review
}

export function requestWorkReview(ctx: Context, args: Args, work: Work) {
  check(!work.social && !work.search, 'This imported task requires the original workspace.', 409)
  const result = requestReview(ctx, args, work.id)
  // Human edits replace submittedBy. Only a fresh, claimed submission can
  // transfer the right to retrieve this brief's approved copy.
  if (work.brief) result.briefAgentId = ctx.actor.kind === 'agent' ? ctx.actor.id : undefined
  return result
}

function currentWork(brand: Brand, review: Review) {
  if (review.workId === undefined) return
  const work = brand.work.find((w) => w.id === review.workId)
  // Reviews predating workVersion still have the original output and task link.
  if (
    work &&
    work.status === 'open' &&
    work.output === review.body &&
    (review.workVersion === undefined || review.workVersion === work.version) &&
    brand.reviews.findLast((r) => r.workId === work.id) === review
  )
    return work
}

function checkWork(brand: Brand, review: Review) {
  const work = currentWork(brand, review)
  check(
    review.workId === undefined || work,
    'The task or its output changed. Request a new version before continuing.',
    409,
  )
  return work
}

// Decisions advance the version. Only a final human decision belongs to the settled draft.
export function settledDecision(review: Review) {
  const vote = review.decisions?.at(-1)
  if (
    vote &&
    vote.decision === review.status &&
    !vote.partial &&
    vote.actor?.kind === 'person' &&
    Number.isFinite(Date.parse(vote.at)) &&
    vote.version === review.version - 1
  )
    return vote
}

export function signedDraft(review: Review, work?: Work) {
  const vote = settledDecision(review)
  if (
    review.kind !== 'content' ||
    review.status !== 'approved' ||
    review.record ||
    !review.body ||
    !vote ||
    review.workId !== work?.id ||
    (work && (work.output !== review.body || work.status === 'cancelled' || work.search?.simulated)) ||
    (!work && !review.social)
  )
    return
  return { version: vote.version as number, at: vote.at as string, by: vote.actor.id as string }
}

export function approvedBrief(
  latest: ReadonlyMap<string, Review>,
  agentId: string,
  review?: Review,
  work?: Work,
) {
  check(
    work?.brief &&
      !work.media &&
      !work.social &&
      !work.search &&
      !work.parentId &&
      !work.claimantId &&
      (!(work.assigneeId || work.briefTargeted) || work.assigneeId === agentId) &&
      review?.briefAgentId === agentId &&
      !review.social &&
      !review.searchStages,
    'Review unavailable.',
    403,
  )
  const signed = signedDraft(review, work)
  // Final approval closes the brief and advances Work once after the last edit.
  check(
    signed &&
      work.status === 'completed' &&
      work.version === review.workVersion + 1 &&
      latest.get(work.id) === review,
    'Approved revision required.',
    409,
  )
  return { id: review.id, workId: work.id, version: review.version, body: review.body, approvedAt: signed.at }
}

function proposedEntry(brand: Brand, review: Review) {
  if (review.record?.id) return brand.entries.find((e) => e.id === review.record.id)
}

// An inline edit changes submittedBy, but the proposal still came from an agent.
export function isAgentBookProposal(review: Review) {
  return Boolean(
    review.record &&
    (review.proposalAgentId ||
      review.submittedBy?.kind === 'agent' ||
      review.revisions?.some((r: Args) => r.submittedBy?.kind === 'agent')),
  )
}

export function bookProposalBlocked(brand: Brand, review: Review, entry = proposedEntry(brand, review)) {
  return isAgentBookProposal(review) && recordRule(getReviewPolicy(brand), review.record, entry) === 'blocked'
}

/** Membership edits share the brand write lock with decisions. A removal must never complete
 * an all-person vote, and rejoining must not revive a former member's vote. */
export function resetEditorApprovals(brand: Brand) {
  if (getReviewPolicy(brand).approver !== 'editor') return
  for (const review of brand.reviews)
    if (review.status === 'waiting' && !proposedEntry(brand, review)?.locked)
      review.approvalRound = (review.approvalRound ?? 0) + 1
}

function eligiblePeople(reviewers: Actor[], approver: ReviewPolicy['approver']) {
  return new Map(
    reviewers
      .filter(
        (r) => r.kind === 'person' && (r.role === 'owner' || (approver === 'editor' && r.role === 'editor')),
      )
      .map((r) => [r.id, r]),
  )
}

/** The version identifies the proposal, the policy version the rules, and the round
 * the eligible team. Only votes matching all three can count toward a decision. */
function approvalProgress(ctx: Context, review: Review): ApprovalProgress {
  const { brand, actor, reviewers } = ctx
  const policy = getReviewPolicy(brand)
  const entry = proposedEntry(brand, review)
  const approvals = policy.approvals ?? 'one'
  const people = eligiblePeople(
    reviewers ?? (approvals === 'one' ? [actor] : []),
    entry?.locked ? 'owner' : policy.approver,
  )
  const stages = reviewStages(review)
  const index = stages?.length ? currentStage(review, policy.version) : undefined
  const stage = index !== undefined ? stages?.[index] : undefined
  const missingReviewer = stage?.people.some((p) => !people.has(p.id))
  if (stage) for (const id of people.keys()) if (!stage.people.some((p) => p.id === id)) people.delete(id)
  const required = stage
    ? stage.rule === 'all'
      ? stage.people.length
      : 1
    : approvals === 'all'
      ? Math.max(1, people.size)
      : approvals === 'one'
        ? 1
        : approvals
  const round = review.approvalRound ?? 0
  const voted = new Set<string>()
  for (const d of review.decisions) {
    if (
      d.decision === 'approved' &&
      d.partial === true &&
      d.stage === (stage ? index : undefined) &&
      d.version === review.version &&
      d.policyVersion === policy.version &&
      d.approvalRound === round &&
      d.actor.kind === 'person' &&
      people.has(d.actor.id)
    )
      voted.add(d.actor.id)
  }
  const voters = [...voted].map((id) => ({ id, name: people.get(id)!.name }))
  const canApprove =
    actor.kind === 'person' &&
    people.get(actor.id)?.role === actor.role &&
    !voted.has(actor.id) &&
    people.size >= required &&
    !missingReviewer &&
    !bookProposalBlocked(brand, review, entry) &&
    !draftSourceIssue(brand, review.bookRefs, ctx.now) &&
    !importedReview(brand, review) &&
    (!review.record?.id ||
      Boolean(entry && !isArchived(entry, ctx.now) && entry.version === review.record.baseVersion)) &&
    (review.workId === undefined || Boolean(currentWork(brand, review)))
  return {
    required,
    ...(index !== undefined && {
      stage: index,
      assigned: people.has(actor.id) && actor.kind === 'person',
      missingReviewer: !!missingReviewer,
    }),
    eligible: people.size,
    approved: voters.length,
    voters,
    canApprove,
    round,
    policyVersion: policy.version,
  }
}

/** Project per-reader permissions without persisting them or the team directory. */
export function reviewView(ctx: Context, review: Review): Review {
  return review.status === 'waiting' && ctx.reviewers
    ? { ...review, approvalProgress: approvalProgress(ctx, review) }
    : review
}

function editReview(ctx: Context, args: Args) {
  const { brand, actor, now } = ctx
  requireDecisionMaker(ctx, 'edit')
  check(args.brandId === undefined || args.brandId === brand.id, 'Brand unavailable', 403)
  check(
    Object.keys(args).every((key) => ['brandId', 'requestId', 'id', 'version', 'body'].includes(key)),
    'Only the proposed text can be edited',
  )
  const review = findReview(brand, str(args.id, 'id', 128))
  requireActiveReview(brand, review)
  check(Number.isSafeInteger(args.version) && args.version > 0, 'Invalid review version')
  check(!review.record?.archive, 'Archive requests cannot be edited inline.', 409)
  check(review.status === 'waiting', 'Only a review awaiting a decision can be edited.', 409)
  check(review.version === args.version, 'This review changed. Read the latest version before editing.', 409)
  if (reviewStages(review).length) {
    const progress = approvalProgress(ctx, review)
    check(
      progress.assigned && !progress.missingReviewer && !progress.voters.some((v) => v.id === actor.id),
      'Only a current reviewer can edit this draft.',
      403,
    )
  }
  const work = checkWork(brand, review)
  const body = str(args.body, 'body', work ? workOutputLimit : 100_000)
  check(body !== (review.record?.body ?? review.body).trim(), 'Make a change before saving.')

  if (review.record) {
    check(!work && review.kind === 'knowledge', 'Invalid review target', 409)
    const record = { ...review.record, body }
    rehearse(ctx, record, checkBase(brand, record))
    revise(ctx, review, { record })
  } else {
    check(review.kind === 'content', 'Invalid review target', 409)
    revise(ctx, review, { body })
    if (work) {
      Object.assign(work, { output: body, savedBy: actor.name, savedAt: now, updatedAt: now })
      delete work.offer
      work.version++
      review.workVersion = work.version
    }
  }
  ctx.event('review.edited', review.title)
  return review
}

export function checkDecisionRetry(_ctx: Context, args: Args) {
  check(
    ['plannedFor', 'handoffNow', 'scheduleVersion', 'installationId', 'reviewBy'].every(
      (key) => args[key] === undefined,
    ),
    'Scheduling requires the original workspace.',
    403,
  )
}

export function reviewSourceIssue(brand: Brand, review: Review, now: string, at = now) {
  if (review.learning) return learningIssue(brand, review.learning, now)
  if (review.bookRefs?.length) return draftSourceIssue(brand, review.bookRefs, now, at)
  const source =
    review.social?.source ?? (review.workId && brand.work.find((w) => w.id === review.workId)?.search?.source)
  if (source && !currentCitation(brand, source, at, now))
    return 'The cited Book version changed, expired or conflicts with another record. Start a new draft with a current source.'
}

function decideReview(ctx: Context, args: Args) {
  const { brand, actor, now } = ctx
  requireDecisionMaker(ctx, 'decide')
  check(decisions.includes(args.decision), 'Invalid decision')
  const review = findReview(brand, args.id)
  requireActiveReview(brand, review)
  checkDecisionRetry(ctx, args)
  const open =
    review.status === 'waiting' || (review.status === 'changes_requested' && args.decision === 'declined')
  check(open, `This review is already settled: ${review.status.replaceAll('_', ' ')}`, 409)
  check(
    review.version === args.version,
    'This review changed while you were reading it. Check the new version before deciding.',
    409,
  )
  const comment = args.comment === undefined || args.comment === '' ? undefined : str(args.comment, 'comment')
  check(args.decision !== 'changes_requested' || comment, 'Say what needs to change')

  const policyVersion = getReviewPolicy(brand).version
  const approvalRound = review.approvalRound ?? 0
  check(
    (args.policyVersion === undefined || args.policyVersion === policyVersion) &&
      (args.approvalRound === undefined || args.approvalRound === approvalRound),
    'The rules or eligible reviewers changed. Review the current requirements before deciding.',
    409,
  )
  const progress = approvalProgress(ctx, review)
  const stage = progress.stage !== undefined ? reviewStages(review)[progress.stage] : undefined
  if (progress.stage !== undefined) {
    check(
      args.stage === progress.stage &&
        args.policyVersion === policyVersion &&
        args.approvalRound === approvalRound,
      'The review stage changed. Check the current assignment.',
      409,
    )
    check(
      progress.assigned && !progress.missingReviewer,
      'Only assigned reviewers can decide this stage.',
      403,
    )
    check(!progress.voters.some((v) => v.id === actor.id), 'You already approved this version.', 409)
  }
  const decision = {
    ...(stage && { stage: progress.stage, stageName: stage.name }),
    decision: args.decision,
    comment,
    actor: { ...actor },
    at: now,
    version: review.version,
    policyVersion,
    approvalRound,
  }
  if (args.decision === 'approved') {
    checkWork(brand, review)
    const issue = reviewSourceIssue(brand, review, now)
    if (issue) check(false, issue, 409)
    const entry = review.record && checkBase(brand, review.record)
    check(
      !bookProposalBlocked(brand, review, entry),
      'The current Book rules block this agent proposal.',
      403,
    )
    check(!entry?.locked || actor.role === 'owner', 'This record is locked. Only an owner can change it', 403)
    check(
      progress.eligible >= progress.required,
      'Too few eligible people to meet the approval requirement.',
      409,
    )
    check(!progress.voters.some((v) => v.id === actor.id), 'You already approved this version.', 409)
    check(progress.canApprove, 'This review cannot be approved. Check the latest version.', 409)
    const count = progress.approved + 1
    Object.assign(decision, { required: progress.required })
    if (stage || count < progress.required) {
      review.decisions.push({ ...decision, partial: true })
      review.updatedAt = now
      ctx.event(
        stage ? 'review.stage' : 'review.vote',
        [review.title, stage?.name, count + ' of ' + progress.required + ' approvals']
          .filter(Boolean)
          .join(' · '),
      )
      return reviewView(ctx, review)
    }
    if (review.record) {
      if (review.record.archive) check(entry && !isArchived(entry, now), 'Already archived.', 409)
      const saved = review.record.archive
        ? archiveRecord(ctx, review.record, { id: review.id, submittedBy: review.submittedBy })
        : saveRecord(ctx, structuredClone(review.record), {
            learning: review.learning,
            reviewId: review.id,
            proposedBy: review.submittedBy,
          })
      review.resultId = saved.id
      review.resultVersion = saved.version
    }
  }
  const brief = currentWork(brand, review)
  if ((brief?.brief || brief?.agentQueue) && args.decision !== 'changes_requested') {
    const accepted = args.decision === 'approved'
    brief.status = accepted ? 'completed' : 'cancelled'
    brief.updatedAt = now
    brief.version++
    if (accepted) {
      brief.completedAt = now
      brief.completedBy = review.submittedBy.name
    }
    ctx.event(accepted ? 'work.complete' : 'work.cancel', brief.title)
  }
  review.decisions.push(decision)
  Object.assign(review, { status: args.decision, updatedAt: now, version: review.version + 1 })
  ctx.event('review.' + args.decision, comment ? `${review.title}: ${comment}` : review.title)
  return review
}

function setReviewPolicy(ctx: Context, args: Args) {
  const { brand, actor, now } = ctx
  check(
    actor.kind === 'person' && actor.role === 'owner',
    'Only the brand owner can change review rules',
    403,
  )
  const current = getReviewPolicy(brand)
  check(
    args.version === current.version,
    'The rules changed since you opened them. Reload and try again.',
    409,
  )
  const next = {
    default: args.default ?? current.default,
    approver: args.approver ?? current.approver,
    approvals: args.approvals === undefined ? (current.approvals ?? 'one') : args.approvals,
    sections: { ...current.sections },
  }
  check(rules.includes(next.default), 'Invalid default rule')
  check(next.approver === 'owner' || next.approver === 'editor', 'Invalid approver')
  check(
    next.approvals === 'one' ||
      next.approvals === 'all' ||
      (Number.isSafeInteger(next.approvals) && next.approvals >= 2),
    'Choose one, all or at least two approvals',
  )
  if (next.approvals !== 'one') {
    check(ctx.reviewers, 'The review team is unavailable. Reload and try again.', 409)
    const available = eligiblePeople(ctx.reviewers, next.approver).size
    check(
      available >= (next.approvals === 'all' ? 1 : next.approvals),
      'The required approvals exceed the number of eligible people.',
    )
  }
  const keys = bookSections(brand.settings)
  for (const section of keys) {
    const rule = args[section]
    if (rule === undefined) continue
    check(rule === 'inherit' || rules.includes(rule), `Invalid rule for ${section}`)
    if (rule === 'inherit') delete next.sections[section]
    else next.sections[section] = rule
  }
  const policy: ReviewPolicy = {
    ...next,
    version: current.version + 1,
    history: [
      ...current.history,
      {
        at: now,
        actor: { ...actor },
        version: current.version,
        default: current.default,
        sections: { ...current.sections },
        approver: current.approver,
        approvals: current.approvals ?? 'one',
      },
    ],
  }
  brand.settings.reviewPolicy = policy
  ctx.event(
    'review.policy_changed',
    `Default ${policy.default}; ` +
      keys.map((s) => `${s} ${policy.sections[s] ?? 'default'}`).join(', ') +
      `; decided by ${policy.approver === 'owner' ? 'owner' : 'owner or editor'}, approvals ${policy.approvals}`,
  )
  return policy
}

const ruleHelp = 'ask, notify, activity, blocked, or inherit to use the default'
export const reviewTools: Tools = {
  comment_review: {
    description: 'Add a team note to the displayed review version.',
    write: true,
    fields: { id: 'Review ID', version: 'number:Review version', body: 'Note' },
    run(ctx, args) {
      requireContributor(ctx.actor)
      check(ctx.actor.kind === 'person', 'Only teammates can leave review comments.', 403)
      const review = findReview(ctx.brand, args.id)
      requireActiveReview(ctx.brand, review)
      check(
        review.version === args.version && ['waiting', 'changes_requested'].includes(review.status),
        'This review changed. Reopen it before commenting.',
        409,
      )
      const note = {
        actor: ctx.actor,
        at: ctx.now,
        version: review.version,
        body: str(args.body, 'comment', 2000),
      }
      review.comments ??= []
      review.comments.push(note)
      ctx.event('review.commented', review.title)
      return note
    },
  },
  propose_archive: {
    description:
      'Request human approval to archive one current brand fact or Book document. This does not permanently delete it. Use get_record first. Approval removes it from briefs and search and preserves restorable history. Wait for approval.',
    write: true,
    fields: {
      id: 'Book record ID from search or get_record',
      baseVersion: 'number: Latest version from get_record',
      reason: 'Why this record should be archived',
      reviewId: 'Previous archive request ID when revising',
      version: 'number: Review version when revising',
    },
    required: ['id', 'baseVersion', 'reason', 'requestId'],
    run(ctx, args) {
      const hit = currentRecords(ctx.brand, ctx.now).find(
        ({ entry, revision }) =>
          entry.id === args.id && !revision.signal && revision.version === entry.version,
      )
      check(hit, 'Choose a current Book record without pending changes.', 409)
      const { id, section, title } = hit.entry
      const body = str(args.reason, 'reason', 2000)
      return requestReview(
        ctx,
        {
          id: args.reviewId,
          version: args.version,
          title: ('Archive “' + title + '”').slice(0, 200),
          body,
          record: { id, baseVersion: args.baseVersion, section, title, body },
        },
        undefined,
        'archive',
      )
    },
  },
  request_review: {
    description:
      'Ask a person to review content or a proposed change to brand knowledge. To answer requested changes, pass the review id and version with the revised proposal. Read the returned status: waiting means nothing has been changed yet.',
    write: true,
    fields: {
      title: 'What the reviewer is deciding',
      body: 'The content itself, or why this knowledge change is needed',
      record: 'Optional proposed knowledge change as a JSON object, using the save_record fields',
      id: 'Review id, only when resubmitting',
      version: 'number: Review version you read, required when resubmitting',
    },
    required: ['title', 'body'],
    run: requestReview,
  },
  edit_review: {
    description: 'Edit a waiting review as a human reviewer. The new version still needs a decision.',
    write: true,
    fields: {
      id: 'Review id',
      version: 'number: Review version being edited',
      body: 'Revised content or proposed knowledge record text',
    },
    required: ['id', 'version', 'body'],
    run: editReview,
  },
  decide_review: {
    description:
      "Record a person's decision on the exact review version they read. The final approval saves a knowledge change. It never publishes or sends content.",
    write: true,
    fields: {
      id: 'Review id',
      version: 'number: Review version being decided',
      policyVersion: 'number: Current policy version shown with this review',
      approvalRound: 'number: Current round shown with this review',
      stage: 'number: Current stage shown on a routed review',
      decision: 'approved, changes_requested or declined',
      comment: 'Note to the submitter, required for changes_requested',
    },
    required: ['id', 'version', 'decision'],
    run: decideReview,
  },
  list_reviews: {
    description: 'List reviews, newest first, including feedback and outcomes.',
    write: false,
    fields: { status: 'Optional: waiting, changes_requested, approved, declined, skipped or applied' },
    run: (ctx, { status }) =>
      ctx.brand.reviews
        .filter((r) => !status || r.status === status)
        .map((r) => reviewView(ctx, r))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
  },
  get_review: {
    description:
      'Read one review. For a queued brief, agents can only read their own approved copy and settled version.',
    write: false,
    fields: { id: 'Review id' },
    required: ['id'],
    run(ctx, { id }) {
      const review = findReview(ctx.brand, id)
      if (ctx.actor.kind === 'agent') {
        const work = ctx.brand.work.find((w) => w.id === review.workId)
        if (work?.brief || review.briefAgentId) {
          requireContributor(ctx.actor)
          return {
            ...approvedBrief(latestWorkReviews(ctx.brand), ctx.actor.id, review, work),
            ...draftCitations(ctx, review.bookRefs),
          }
        }
      }
      return reviewView(ctx, review)
    },
  },
  set_review_policy: {
    description:
      'Brand owner only. Choose which agent knowledge changes wait for a person. Held reviews are never released by a rule change.',
    write: true,
    fields: {
      version: 'number: Policy version you read, 0 if never set',
      default: 'ask, notify, activity or blocked',
      ...Object.fromEntries(sections.map((s) => [s, `Rule for ${s}: ${ruleHelp}`])),
      approver: 'owner, or editor to let owners and editors decide',
      approvals: 'one, all, or an integer of at least 2 eligible people',
    },
    required: ['version'],
    run: setReviewPolicy,
  },
}
