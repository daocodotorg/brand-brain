import { learningMeasurements } from './outcomes.js'
import { currentRecords } from './knowledge.js'
import { latestWorkReviews } from './modules.js'
import { requestBookProposal, requireDecisionMaker, settledDecision } from './reviews.js'
import {
  check,
  learningChannels,
  str,
  type Brand,
  type Learning,
  type LearningChannel,
  type Review,
  type Tool,
} from './types.js'

export const scopeNames = {
  brand: 'Whole brand',
  linkedin: 'LinkedIn',
  threads: 'Threads',
  email: 'Email',
  search: 'Search',
}
type Row = ReturnType<typeof learningMeasurements>[number]

/** Keep the draft and the person's words on their original review. The only text that
 * enters the Book is the reusable instruction a person explicitly sends to review. */
export function correction(review: Review) {
  if (
    review.kind !== 'content' ||
    review.record ||
    !['approved', 'declined', 'changes_requested'].includes(review.status) ||
    !settledDecision(review)
  )
    return
  // An agent can iterate on its own draft. Only a human edit or a request
  // to change or decline the draft is evidence of a correction.
  const before: string | undefined =
    review.submittedBy?.kind === 'person'
      ? review.revisions.findLast((v: Review) => v.body !== review.body)?.body
      : undefined
  const request = review.decisions.findLast(
    (d: { decision: string; comment?: string }) => d.decision !== 'approved' && d.comment,
  )
  if (!before && !request) return
  const feedback: string | undefined = request?.comment ?? settledDecision(review).comment
  return { before, feedback }
}

export function corrections(brand: Brand) {
  const latest = latestWorkReviews(brand)
  const tasks = new Map(brand.work.map((w) => [w.id, w]))
  return brand.reviews
    .filter((r) => {
      if (r.workId && (latest.get(r.workId) !== r || tasks.get(r.workId)?.search?.simulated)) return false
      return !!correction(r)
    })
    .reverse()
}

const normalize = (value: string) => value.trim().toLowerCase()
const duration = (a: string, b: string) => Date.parse(b) - Date.parse(a)
function channelFor(value: string) {
  const name = value === 'organic search' || value === 'seo' ? 'search' : value
  return learningChannels.find((c) => c === name)
}

function direction({ m }: Row) {
  if (!m.denominator || !m.baselineDenominator || m.baselineCount === undefined) return 0
  return Math.sign(m.count / m.denominator - m.baselineCount / m.baselineDenominator)
}

export function resultGroups(brand: Brand, now: string) {
  const groups = new Map<string, Map<string, Row>>()
  const observations = new Map<string, { key: string; sign: number }>()
  for (const row of learningMeasurements(brand, now)) {
    const { m } = row
    const key = JSON.stringify([
      m.channel,
      m.metric,
      normalize(m.audience ?? ''),
      duration(m.windowStart, m.windowEnd),
      m.baselineStart && m.baselineEnd ? duration(m.baselineStart, m.baselineEnd) : null,
    ])
    const group = groups.get(key) ?? new Map<string, Row>()
    // Multiple reports or overlapping windows for one publication count once.
    const old = group.get(m.publicationId)
    if (!old || old.m.windowEnd < m.windowEnd || (old.m.windowEnd === m.windowEnd && old.at <= row.at))
      group.set(m.publicationId, row)
    groups.set(key, group)
    observations.set(row.id, { key, sign: direction(row) })
  }
  // Keep the original comparison even if a later window replaces it in the digest.
  // A contrary result warrants another look. It cannot establish causality.
  const linked = new Map<string, { id: string; title: string; sign: number }[]>()
  for (const { entry, revision } of currentRecords(brand, now)) {
    if (!revision.basis?.length) continue
    const first = observations.get(revision.basis[0].id)
    if (!first?.sign) continue
    const list = linked.get(first.key) ?? []
    list.push({ id: entry.id, title: revision.title, sign: first.sign })
    linked.set(first.key, list)
  }
  return [...groups.entries()]
    .map(([key, group]) => {
      const rows = [...group.values()].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
      const { m } = rows[0]
      const scope = channelFor(m.channel)
      const sign = direction(rows[0])
      const consistent = !!sign && rows.every((row) => direction(row) === sign)
      const candidate: Learning | undefined =
        scope && m.audience && rows.length >= 3 && consistent
          ? { kind: 'results', scope, results: rows.map(({ id, version }) => ({ id, version })) }
          : undefined
      const directions = new Set(rows.map(direction))
      const revisit = linked.get(key)?.filter((rule) => directions.has(-rule.sign)) ?? []
      return { key, rows, m, sign: consistent ? sign : 0, candidate, revisit }
    })
    .sort((a, b) => b.rows[0].at.localeCompare(a.rows[0].at))
}

function sameEvidence(a: Learning, b: Learning) {
  if (a.kind === 'correction' && b.kind === 'correction')
    return a.review.id === b.review.id && a.review.version === b.review.version
  return (
    a.kind === 'results' &&
    b.kind === 'results' &&
    a.results.length === b.results.length &&
    a.results.every((ref, i) => ref.id === b.results[i]?.id && ref.version === b.results[i]?.version)
  )
}

export function existingLearning(brand: Brand, learning: Learning) {
  return brand.reviews.findLast(
    (r) => r.learning && r.status !== 'archived' && sameEvidence(r.learning, learning),
  )
}

export function learningIssue(brand: Brand, learning: Learning, now: string) {
  if (learning.kind === 'correction') {
    if (!corrections(brand).some((r) => r.id === learning.review.id && r.version === learning.review.version))
      return 'The original review changed. Revisit the latest feedback before saving a guideline.'
  } else if (
    !resultGroups(brand, now).some(
      (g) => g.candidate && g.candidate.scope === learning.scope && sameEvidence(g.candidate, learning),
    )
  ) {
    return 'The results changed or expired. Review the current measurements in Learning.'
  }
}

export function guidelineProposal(
  learning: Learning,
  args: { title?: unknown; body?: unknown; reason?: unknown },
) {
  const title = str(args.title, 'title', 120)
  const body = str(args.body, 'guideline', 600)
  const source =
    scopeNames[learning.scope] +
    ' · ' +
    (learning.kind === 'correction'
      ? 'Reviewer feedback'
      : learning.results.length + ' measured publications')
  return {
    title,
    body: str(args.reason, 'reason', 600),
    record: { section: 'guidelines', title, body, source },
  }
}

export const proposeLearning: Tool = {
  description: 'Send a reusable guideline from a correction or comparable results to human review.',
  fields: {
    title: 'Guideline title',
    body: 'Reusable instruction',
    reason: 'Why this should carry forward',
    learning: 'Source revisions and channel',
  },
  write: true,
  run(ctx, args) {
    requireDecisionMaker(ctx, 'decide')
    const { brand, now } = ctx
    check(args.brandId === undefined || args.brandId === brand.id, 'Brand unavailable.', 403)
    const input = args.learning
    check(
      input && typeof input.scope === 'string' && Object.hasOwn(scopeNames, input.scope),
      'Choose a scope.',
    )
    const scope: LearningChannel | 'brand' = input.scope
    let learning: Learning
    if (input.kind === 'correction' && input.review) {
      learning = { kind: 'correction', scope, review: { id: input.review.id, version: input.review.version } }
    } else {
      check(
        input.kind === 'results' &&
          scope !== 'brand' &&
          Array.isArray(input.results) &&
          input.results.every((r: unknown) => r && typeof r === 'object'),
        'Choose a measured pattern.',
      )
      learning = {
        kind: 'results',
        scope,
        results: input.results.map(({ id, version }: { id: string; version: number }) => ({ id, version })),
      }
    }
    const issue = learningIssue(brand, learning, now)
    check(!issue, issue ?? '', 409)
    const prior = existingLearning(brand, learning)
    const revising = prior?.status === 'changes_requested'
    if (revising)
      check(
        prior.id === args.id && prior.version === args.version && prior.learning?.scope === scope,
        'Check the latest change request.',
        409,
      )
    else
      check(
        !args.id && (!prior || prior.status === 'declined'),
        'This learning already has a review. Open it to see the decision.',
        409,
      )
    const review = requestBookProposal(ctx, {
      ...(revising && { id: prior.id, version: prior.version }),
      ...guidelineProposal(learning, args),
    })
    review.learning = learning
    return { id: review.id, version: review.version, status: review.status }
  },
}
