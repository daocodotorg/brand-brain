import { completedBrief } from './briefs.js'
import { currentRecords, isArchived, knowledgeTools, revisionsOf, type Revision } from './knowledge.js'
import { latestWorkReviews } from './modules.js'
import { approvedBrief, getReviewPolicy, signedDraft } from './reviews.js'
import {
  check,
  str,
  type Actor,
  type Args,
  type Brand,
  type BookSource,
  type Context,
  type Entry,
  type Review,
  type Tools,
  type Work,
} from './types.js'

export { signedDraft }

const prefix = 'work-result/'
const measurementFields = {
  channel: 'Channel, e.g. linkedin, threads, organic search',
  publicationId: 'Stable provider publication ID or canonical public URL',
  url: 'Public HTTP(S) URL if the publication has a separate ID',
  publishedAt: 'Publication date in UTC, YYYY-MM-DD or ISO UTC',
  audience: 'Audience measured, if known',
  metric: 'Name of the event counted',
  windowStart: 'First UTC day measured, inclusive',
  windowEnd: 'Last UTC day measured, inclusive',
  count: 'number:Observed event count, including zero',
  denominator: 'number:Measured population, if known',
  baselineStart: 'First UTC day of a pre-publication comparison, inclusive',
  baselineEnd: 'Last UTC day of that comparison, inclusive',
  baselineCount: 'number:Observed count in that comparison',
  baselineDenominator: 'number:Population in that comparison, if known',
  source: 'Report name, URL or ID. Never send credentials.',
  cost: 'number:Measured cost, if known',
  currency: 'Three-letter currency code for cost',
  baseVersion: 'number:For corrections, pass the current signal version and the full replacement measurement',
  share:
    'boolean:For your own non-module brief only. Share channel, metric, dates and counts with authorized agents in this brand. Defaults to false, including on corrections.',
}
const requiredMeasurement = [
  'channel',
  'publicationId',
  'publishedAt',
  'metric',
  'windowStart',
  'windowEnd',
  'count',
  'source',
]
const fields = {
  reviewId: 'Approved content review ID',
  reviewVersion: 'number:Current version of the settled approved review, from get_review',
  workId: 'If supplied, must match the approved review’s Work task',
  ...measurementFields,
}
const workFields = {
  workId: 'ID of the brief you completed without review',
  workVersion: 'number:Version returned on completion',
  ...measurementFields,
}

export function resultReviewer(brand: Brand, actor: Actor) {
  return (
    actor.kind === 'person' &&
    (actor.role === 'owner' || (actor.role === 'editor' && getReviewPolicy(brand).approver === 'editor'))
  )
}

function line(input: unknown, label: string, max: number) {
  const value = str(input, label, max)
  check(!/[\x00-\x1f\x7f\u2028\u2029\uD800-\uDFFF]/u.test(value), 'Invalid ' + label)
  return value
}

function day(input: unknown, label: string, now: string) {
  const value = str(input, label, 30)
  const ms = Date.parse(value)
  check(
    /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z)?$/.test(value) &&
      Number.isFinite(ms) &&
      new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10),
    'Use a valid UTC date for ' + label + '.',
  )
  check(ms <= Date.parse(now), label + ' cannot be in the future.')
  return value.slice(0, 10)
}

function count(value: unknown, label: string, min = 0) {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min,
    'Use a whole number of at least ' + min + ' for ' + label + '.',
  )
  return value
}

function publicUrl(value: string, max: number) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    check(false, 'Use a public HTTP or HTTPS URL.')
  }
  check(
    /^https?:\/\//i.test(value) && !url.username && !url.password && !/[\\\s]/.test(value),
    'Use a public HTTP or HTTPS URL without credentials.',
  )
  check(url.href.length <= max, 'Shorten the URL or supply the provider ID.')
  return url.href
}

function measurement(a: Args, now: string) {
  const publishedAt = day(a.publishedAt, 'Publication date', now)
  const windowStart = day(a.windowStart, 'Window start', now)
  const windowEnd = day(a.windowEnd, 'Window end', now)
  check(
    publishedAt <= windowStart && windowStart <= windowEnd,
    'Measure from publication onward, in date order.',
  )
  const baseline = [a.baselineCount, a.baselineStart, a.baselineEnd, a.baselineDenominator].some(
    (x) => x !== undefined,
  )
  const baselineStart = baseline ? day(a.baselineStart, 'Baseline start', now) : undefined
  const baselineEnd = baseline ? day(a.baselineEnd, 'Baseline end', now) : undefined
  if (baselineStart && baselineEnd)
    check(
      baselineStart <= baselineEnd && baselineEnd < publishedAt,
      'Use a baseline entirely before publication.',
    )
  const id = line(a.publicationId, 'publication ID', 500)
  const reference = (value: string) => {
    check(!/^(?:data|javascript|file|blob):/i.test(value), 'Use a report or publication ID or a public URL.')
    return value.includes('://') ? publicUrl(value, 500) : value
  }
  const publicationId = reference(id)
  const currency = a.currency === undefined ? undefined : line(a.currency, 'currency', 3).toUpperCase()
  if (a.cost !== undefined || currency !== undefined)
    check(
      Number.isFinite(a.cost) && a.cost >= 0 && currency && /^[A-Z]{3}$/.test(currency),
      'Enter a nonnegative cost with a three-letter currency code.',
    )
  return {
    channel: line(a.channel, 'channel', 64).toLowerCase(),
    publicationId,
    publishedAt:
      a.publishedAt.trim().length === 10 ? publishedAt : new Date(a.publishedAt.trim()).toISOString(),
    url: a.url === undefined ? undefined : publicUrl(line(a.url, 'URL', 1000), 1000),
    audience: a.audience === undefined ? undefined : line(a.audience, 'audience', 160),
    metric: line(a.metric, 'metric', 64).toLowerCase(),
    windowStart,
    windowEnd,
    count: count(a.count, 'count'),
    denominator: a.denominator === undefined ? undefined : count(a.denominator, 'denominator', 1),
    baselineStart,
    baselineEnd,
    baselineCount: baseline ? count(a.baselineCount, 'baseline count') : undefined,
    baselineDenominator:
      a.baselineDenominator === undefined
        ? undefined
        : count(a.baselineDenominator, 'baseline denominator', 1),
    cost: a.cost as number | undefined,
    currency,
    source: reference(line(a.source, 'source', 500)),
  }
}

type Measurement = ReturnType<typeof measurement>
function summary(m: Measurement) {
  const tally = (n: number, total?: number) => m.metric + ' · ' + n + (total ? ' / ' + total : '')
  return [
    'Follow-up · ' + m.windowStart + ' – ' + m.windowEnd + ' · ' + tally(m.count, m.denominator),
    m.baselineCount === undefined
      ? 'Baseline unknown'
      : 'Baseline · ' +
        m.baselineStart +
        ' – ' +
        m.baselineEnd +
        ' · ' +
        tally(m.baselineCount, m.baselineDenominator),
    'Reported observation only. These counts do not establish cause.',
    m.channel + ' · Published ' + m.publishedAt.slice(0, 10) + (m.audience ? ' · ' + m.audience : ''),
    m.cost !== undefined && 'Cost · ' + m.cost + ' ' + m.currency,
    'Report · ' + m.source,
  ]
    .filter(Boolean)
    .join('\n')
}

// record_signal keys by (source, externalId). The publication is the stable source,
// and the report is the origin. Correcting the report cannot create a second result.
const resultPrefix = (brand: Brand) => prefix + '1/' + brand.id + '/'
const resultKey = (brand: Brand, subject: string, version: number, m: Measurement) =>
  resultPrefix(brand) +
  subject +
  '/' +
  JSON.stringify([version, m.channel, m.metric, m.windowStart, m.windowEnd])
const workResultKey = (brand: Brand, work: Work, m: Measurement) =>
  resultKey(brand, 'work/' + work.id, work.version, m)
const reviewCitation = (review: Review) => `Approved draft v${review.version - 1} · Review ${review.id}`
const workCitation = (work: Work) => `Completed work v${work.version} · Work ${work.id}`

function matchesReview(brand: Brand, entry: Entry, review: Review, data: Args, m: Measurement) {
  return (
    data.brandId === brand.id &&
    data.reviewId === review.id &&
    data.reviewVersion === review.version &&
    data.approvedVersion === review.version - 1 &&
    data.workId === review.workId &&
    entry.source === m.publicationId &&
    entry.signal.externalId === resultKey(brand, review.id, data.approvedVersion, m)
  )
}

// Treat even a portable archive as untrusted input. Never reuse stored permissions
// or identity fields when a person opens a correction.
export function reviewResults(brand: Brand, review: Review, now: string) {
  return brand.entries
    .flatMap((entry) => {
      if (
        !entry.signal?.externalId?.startsWith(resultPrefix(brand) + review.id + '/') ||
        isArchived(entry, now)
      )
        return []
      try {
        const data = JSON.parse(entry.body.split('\n\n').at(-1)!)
        const m = measurement(data, now)
        if (!matchesReview(brand, entry, review, data, m)) return []
        const publicationUrl = m.url ?? (/^https?:\/\//.test(m.publicationId) ? m.publicationId : undefined)
        return [{ entry, measurement: m, summary: summary(m), publicationUrl }]
      } catch {
        return []
      }
    })
    .reverse()
}

// UTC day inputs are inclusive. When the caller supplies an instant, honor its precision.
function onOrAfter(value: string, at: string | undefined) {
  if (!at) return false
  return value.length === 10 ? value >= at.slice(0, 10) : Date.parse(value) >= Date.parse(at)
}

/** For displaying a past decision only. These exact versions can be expired
 * or superseded and must never be used to propose new guidance. */
export function citedMeasurements(brand: Brand, refs: BookSource[], now: string) {
  const entries = new Map(brand.entries.map((e) => [e.id, e]))
  return refs.flatMap(({ id, version }) => {
    const entry = entries.get(id)
    const revision = entry && revisionsOf(entry).find((r) => r.version === version)
    if (revision?.change !== 'signal' || !revision.signal?.externalId?.startsWith(prefix)) return []
    try {
      const m = measurement(JSON.parse(revision.body.split('\n\n').at(-1)!), now)
      return [{ id, version, m }]
    } catch {
      return []
    }
  })
}

/** For the team's learning review and its assigned worker. Use the latest eligible draft and
 * actual publication identity, never a tag, pasted signal or imported report. */
export function learningMeasurements(brand: Brand, now: string) {
  const byId = new Map(brand.reviews.map((r) => [r.id, r]))
  const latest = latestWorkReviews(brand)
  const tasks = new Map(brand.work.map((w) => [w.id, w]))
  return currentRecords(brand, now).flatMap(({ entry, revision }) => {
    const signal = revision.signal
    if (
      !signal?.externalId?.startsWith(resultPrefix(brand)) ||
      signal.expiresAt <= now ||
      revision.change !== 'signal' ||
      revision.version !== entry.version
    )
      return []
    try {
      const data = JSON.parse(revision.body.split('\n\n').at(-1)!)
      const m = measurement(data, now)
      if (signal.observedAt !== m.windowEnd + 'T00:00:00.000Z' || signal.origin !== m.source) return []
      let approvedExcerpt: string | undefined
      if (data.reviewId) {
        const review = byId.get(data.reviewId)
        const task = tasks.get(data.workId)
        if (
          !review ||
          (task && latest.get(task.id) !== review) ||
          !matchesReview(brand, entry, review, data, m)
        )
          return []
        const signed = signedDraft(review, task)
        if (!signed || data.approvedAt !== signed.at || !onOrAfter(m.publishedAt, signed.at)) return []
        approvedExcerpt = review.body.slice(0, 600)
      } else {
        const work = completedBrief(brand, revision.author.id, data.workId, data.workVersion)
        if (
          revision.author.kind !== 'agent' ||
          data.brandId !== brand.id ||
          data.completedAt !== work.completedAt ||
          entry.source !== m.publicationId ||
          signal.externalId !== workResultKey(brand, work, m)
        )
          return []
      }
      return [
        {
          id: entry.id,
          version: revision.version,
          at: revision.recordedAt,
          expires: signal.expiresAt,
          m,
          approvedExcerpt,
        },
      ]
    } catch {
      return []
    }
  })
}

// Rebuild a single revision so even matching, budget omissions and history
// cannot disclose the report or the original task to a peer.
function briefObservation(
  id: string,
  revision: Revision,
  m: Measurement,
  own?: { id: string; title: string; citation: string },
) {
  const { observedAt, expiresAt } = revision.signal!
  const tally = m.count + (m.denominator ? ' / ' + m.denominator : '')
  const safe: Revision = {
    version: revision.version,
    section: 'learnings',
    title: m.metric + ' · ' + (own?.title ?? m.channel),
    body: [
      ...(own ? [own.citation, m.channel + ' · Published ' + m.publishedAt.slice(0, 10)] : [m.channel]),
      m.windowStart + ' – ' + m.windowEnd + ' · ' + m.metric + ' · ' + tally,
      'Reported observation only. These counts do not establish cause.',
    ].join('\n'),
    tags: ['Measured result'],
    effectiveFrom: revision.effectiveFrom,
    recordedAt: revision.recordedAt,
    author: own ? revision.author : { kind: 'agent', id: '', name: '', role: 'viewer' },
    evidence: 'supplied',
    change: 'signal',
    source: own?.id,
    signal: { observedAt, expiresAt },
  }
  return { ...safe, id, revisions: [safe] }
}

// Hosted briefs normally exclude signals. Check the reporting agent against the
// live task on every read, including when another agent requests a shared result.
export function briefMeasurements(brand: Brand, agentId: string, now: string, independent = false) {
  const latest = latestWorkReviews(brand)
  const tasks = new Map(brand.work.map((work) => [work.id, work]))
  return currentRecords(brand, now).flatMap(({ entry, revision }) => {
    const { author, signal } = revision
    const own = author.id === agentId
    if (
      author.kind !== 'agent' ||
      (!own && !independent) ||
      revision.change !== 'signal' ||
      revision.version !== entry.version ||
      revision.body !== entry.body ||
      revision.source !== entry.source ||
      !signal?.externalId?.startsWith(resultPrefix(brand)) ||
      signal.externalId !== entry.signal?.externalId ||
      !(Date.parse(signal.expiresAt) > Date.parse(now)) ||
      isArchived(entry, now)
    )
      return []
    try {
      const data = JSON.parse(revision.body.split('\n\n').at(-1)!)
      if ((!own && data.share !== true) || data.reportedVia !== 'agent') return []
      const m = measurement(data, now)
      if (signal.observedAt !== m.windowEnd + 'T00:00:00.000Z' || signal.origin !== m.source) return []
      const work = tasks.get(data.workId)
      if (!work) return []
      const review = latest.get(data.workId)
      if (review) {
        const signed = approvedBrief(latest, author.id, review, work)
        if (
          !matchesReview(brand, entry, review, data, m) ||
          data.approvedAt !== signed.approvedAt ||
          !onOrAfter(m.publishedAt, signed.approvedAt)
        )
          return []
      } else {
        if (!independent) return []
        completedBrief(brand, author.id, data.workId, data.workVersion)
        if (
          data.brandId !== brand.id ||
          data.completedAt !== work.completedAt ||
          !onOrAfter(m.publishedAt, work.completedAt) ||
          entry.source !== m.publicationId ||
          signal.externalId !== workResultKey(brand, work, m)
        )
          return []
      }
      const { id, title } = review ?? work
      const citation = review ? reviewCitation(review) : workCitation(work)
      return [briefObservation(entry.id, revision, m, own ? { id, title, citation } : undefined)]
    } catch {
      // Invalid or superseded evidence cannot contribute even a search term.
      return []
    }
  })
}

function checkFields(a: Args, allowed: Record<string, string>) {
  check(
    Object.keys(a).every((k) => k === 'brandId' || k === 'requestId' || Object.hasOwn(allowed, k)),
    'Only measured result fields are accepted.',
  )
  check(a.share === undefined || typeof a.share === 'boolean', 'Use a boolean for share.')
}

// Receipt replay bypasses the write handler. Revalidate authority without
// resubmitting an old count over a newer correction.
export function checkWorkResultRetry(ctx: Context, a: Args) {
  const { actor, brand, now } = ctx
  check(a.brandId === undefined || a.brandId === brand.id, 'Brand unavailable', 403)
  check(actor.kind === 'agent' && actor.role === 'editor', 'Agent access required.', 403)
  checkFields(a, workFields)
  str(a.requestId, 'request ID', 150)
  const work = completedBrief(
    brand,
    actor.id,
    str(a.workId, 'work ID', 128),
    count(a.workVersion, 'workVersion', 1),
  )
  const m = measurement(a, now)
  check(
    [m.publishedAt, a.windowStart.trim(), a.windowEnd.trim()].every((value) =>
      onOrAfter(value, work.completedAt),
    ),
    'Publication and measurement must be on or after completion.',
  )
  return { work, m }
}

export function checkResultRetry(ctx: Context, a: Args) {
  const { actor, brand, now } = ctx
  check(a.brandId === undefined || a.brandId === brand.id, 'Brand unavailable', 403)
  check(
    actor.kind === 'agent'
      ? actor.role === 'editor'
      : resultReviewer(brand, actor) &&
          (!ctx.reviewers ||
            ctx.reviewers.some((p) => p.kind === 'person' && p.id === actor.id && p.role === actor.role)),
    'Only a current reviewer or an authorized agent can record a result.',
    403,
  )
  checkFields(a, fields)
  const review = brand.reviews.find((r) => r.id === a.reviewId)
  check(review && review.version === a.reviewVersion, 'Check the approved review and version.', 409)
  const work = brand.work.find((t) => t.id === review.workId)
  const signed = signedDraft(review, work)
  check(
    signed &&
      (a.workId === undefined || work?.id === a.workId) &&
      (!work || brand.reviews.findLast((r) => r.workId === work.id) === review),
    'Choose the current approved draft, excluding simulated Search tasks.',
    409,
  )
  const m = measurement(a, now)
  check(onOrAfter(m.publishedAt, signed.at), 'Publication must be on or after approval.')
  check(
    !review.social || m.channel === review.social.platform,
    'Channel differs from the approved draft.',
    409,
  )
  const module = review.social ? 'social' : work?.search ? 'search' : undefined
  check(actor.kind !== 'agent' || !module, 'This imported result is read-only for agents.', 403)
  if (a.share) {
    check(actor.kind === 'agent' && !module, 'Only your own ordinary brief results can be shared.', 403)
    approvedBrief(latestWorkReviews(brand), actor.id, review, work)
  }

  return { signed, review, work, m }
}

export function recordResult(ctx: Context, a: Args) {
  const { brand, actor } = ctx
  const { signed, review, work, m } = checkResultRetry(ctx, a)
  return saveMeasurement(ctx, a, m, {
    externalId: resultKey(brand, review.id, signed.version, m),
    title: review.title,
    citation: reviewCitation(review),
    data: {
      brandId: brand.id,
      workId: work?.id,
      reviewId: review.id,
      reviewVersion: review.version,
      approvedVersion: signed.version,
      approvedAt: signed.at,
      approvedBy: signed.by,
      book: review.social?.source ?? work?.search?.source,
      // The review retains the live installation binding. It must not travel
      // with evidence when a brand is exported.
      reportedVia: actor.kind === 'person' ? 'manual' : 'agent',
    },
  })
}

export function recordWorkResult(ctx: Context, a: Args) {
  const { work, m } = checkWorkResultRetry(ctx, a)
  return saveMeasurement(ctx, a, m, {
    externalId: workResultKey(ctx.brand, work, m),
    title: work.title,
    citation: workCitation(work),
    data: {
      brandId: ctx.brand.id,
      workId: work.id,
      workVersion: work.version,
      completedAt: work.completedAt,
      reportedVia: 'agent',
    },
  })
}

function saveMeasurement(
  ctx: Context,
  a: Args,
  m: Measurement,
  { externalId, title, citation, data }: { externalId: string; title: string; citation: string; data: Args },
) {
  const { brand, actor, now } = ctx
  const existing = brand.entries.find(
    (e) => e.source === m.publicationId && e.signal?.externalId === externalId,
  )
  // Keep private results byte-compatible with existing evidence. Each correction
  // replaces the sharing decision as well as the measurement.
  const evidence = { ...data, ...(a.share === true && { share: true }), ...m }
  const body = `${summary(m)}\n${citation}\n\n${JSON.stringify(evidence)}`
  if (a.baseVersion !== undefined) count(a.baseVersion, 'baseVersion', 1)
  if (existing) {
    check(!isArchived(existing, now), 'This result is archived.', 409)
    if (existing.body === body) return { id: existing.id, version: existing.version, status: 'unchanged' }
    check(
      a.baseVersion === existing.version,
      'This result already exists. Check its version before correcting it.',
      409,
    )
    const previous = revisionsOf(existing).at(-1)!
    check(
      actor.kind === 'person' || (previous.author.kind === 'agent' && previous.author.id === actor.id),
      'Only a reviewer or the original reporting agent can correct this result.',
      403,
    )
  } else check(a.baseVersion === undefined, 'No matching result to correct.', 409)

  const result = knowledgeTools.record_signal.run(ctx, {
    title: (m.metric + ' · ' + title).slice(0, 200).replace(/[\uD800-\uDBFF]$/, ''),
    source: m.publicationId,
    origin: m.source,
    observedAt: m.windowEnd,
    externalId,
    body,
    tags: ['Measured result'],
  })
  return { id: result.id, version: result.version, status: result.status }
}

export const outcomeTools: Tools = {
  record_result: {
    write: true,
    keywords: 'outcome measurement metric analytics publication performance correction',
    description:
      'Record a sourced measurement for an approved draft as untrusted evidence. Use inclusive UTC days. No publishing or changes to guidance.',
    fields,
    required: ['reviewId', 'reviewVersion', ...requiredMeasurement],
    run: recordResult,
  },
  record_work_result: {
    write: true,
    keywords: 'outcome measurement metric analytics publication performance correction',
    description:
      'Record a sourced publication measurement for a brief you completed without review. Use inclusive UTC days. Saves an untrusted observation only. Never approves or publishes.',
    fields: workFields,
    required: ['workId', 'workVersion', 'requestId', ...requiredMeasurement],
    run: recordWorkResult,
  },
  record_signal: {
    ...knowledgeTools.record_signal,
    run(ctx, args) {
      check(
        !(typeof args.externalId === 'string' && args.externalId.trim().startsWith(prefix)),
        'Use record_result for approved drafts or record_work_result for briefs completed without review.',
        403,
      )
      return knowledgeTools.record_signal.run(ctx, args)
    },
  },
}
