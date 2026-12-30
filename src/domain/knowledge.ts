import { bookSections, createLabel, recordTags, tagName, tagsOf } from './book.js'
import { latestWorkReviews } from './modules.js'
import {
  check,
  learningChannels,
  str,
  type BookSource,
  type Learning,
  type LearningChannel,
} from './types.js'
import type { Actor, Args, Brand, Context, Entry, Tools } from './types.js'

/** Immutable once written. `version` orders what we learned, `effectiveFrom` orders when it applies. */
export interface Revision {
  scope?: Learning['scope']
  basis?: BookSource[]
  version: number
  section: Entry['section']
  category?: string
  title: string
  body: string
  source?: string
  tags: string[]
  key?: string
  effectiveFrom: string
  archiveAt?: string
  recordedAt: string
  author: Actor
  /** 'carried' means the text changed but the source was inherited from the previous revision. */
  evidence: 'supplied' | 'carried' | 'none'
  change: 'created' | 'edited' | 'restored' | 'archived' | 'signal'
  restoredFrom?: number
  reviewId?: string
  proposedBy?: Actor
  signal?: Signal
  /** Hosted consent belongs to this revision only. It is not part of public signal provenance. */
  agentSignal?: { brandId: string; share: boolean }
}
export interface Signal {
  externalId?: string
  origin?: string
  observedAt: string
  expiresAt: string
}
export interface SaveOptions {
  learning?: Learning
  /** Set by the review module so history shows who proposed the text as well as who approved it. */
  reviewId?: string
  proposedBy?: Actor
}

const GUIDANCE = new Set<string>(['profile', 'guidelines', 'goals'])
const SIGNAL_DAYS = 90
const DAY = 86_400_000

// ---------- validation ----------

/** Accepts a date (UTC midnight) or a date-time with an explicit offset, so no result depends on the server's timezone. */
function instant(value: unknown, label: string): string {
  const match =
    typeof value === 'string'
      ? /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(
          value.trim(),
        )
      : null
  check(match, `Invalid ${label}: use a date or an ISO date-time with a timezone`)
  const [, year, month, day] = match.map(Number)
  const calendar = new Date(Date.UTC(year, month - 1, day))
  const ms = Date.parse(match[0])
  check(
    calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day && Number.isFinite(ms),
    `Invalid ${label}`,
  )
  return new Date(ms).toISOString()
}

const given = <T>(value: T): value is NonNullable<T> => value !== undefined && value !== null
const optionalInstant = (value: unknown, label: string, fallback: string) =>
  given(value) && value !== '' ? instant(value, label) : fallback

/** undefined keeps the previous value, an empty string clears it. */
function optionalText(value: unknown, label: string, previous: string | undefined, max: number) {
  if (!given(value)) return previous
  return value === '' ? undefined : str(value, label, max)
}

export const categoryLimit = 60
export const categoryPattern = /^[^\x00-\x1f\x7f]+$/

// An explicit empty category is a request to clear the label, including in reviews.
export function categoryName(value: unknown): string {
  check(typeof value === 'string', 'Invalid category')
  const name = value.trim()
  check(
    name.length <= categoryLimit && (!name || categoryPattern.test(name)),
    'Use a category of up to 60 characters on one line',
  )
  return name
}

function recordCategory(value: unknown, previous?: string) {
  return value === undefined ? previous : categoryName(value) || undefined
}

function tagList(value: unknown, previous: string[]): string[] {
  if (!given(value)) return previous
  check(Array.isArray(value) && value.length <= 20, 'Invalid tags')
  return [...new Set(value.map((tag) => str(tag, 'tag', 60)))]
}

function requireWriter(ctx: Context) {
  check(
    ctx.actor.role === 'owner' || ctx.actor.role === 'editor',
    'You do not have permission to change records',
    403,
  )
}

function requirePerson(ctx: Context, message: string) {
  requireWriter(ctx)
  check(ctx.actor.kind === 'person', message, 403)
}

function requireUnlocked(ctx: Context, entry: Entry) {
  check(
    !entry.locked || (ctx.actor.kind === 'person' && ctx.actor.role === 'owner'),
    'This record is locked. Only an owner can change it',
    403,
  )
}

function findEntry(brand: Brand, id: unknown): Entry {
  const wanted = str(id, 'id', 200)
  const entry = brand.entries.find((item) => item.id === wanted)
  check(entry, 'Record not found', 404)
  return entry
}

function requireBase(entry: Entry, baseVersion: unknown) {
  check(Number.isInteger(baseVersion), 'baseVersion is required to change an existing record')
  check(
    baseVersion === entry.version,
    `Conflict: this record is now at version ${entry.version}, your change was based on version ${baseVersion}. Reload it and try again`,
    409,
  )
}

// ---------- revisions and time ----------

/** Reads tolerate entries created without history; nothing is written back until the next change. */
export function revisionsOf(entry: Entry): Revision[] {
  if (Array.isArray(entry.revisions) && entry.revisions.length) return entry.revisions
  const recordedAt = entry.updatedAt ?? entry.createdAt ?? new Date(0).toISOString()
  return [
    {
      version: entry.version,
      section: entry.section,
      category: entry.category,
      title: entry.title,
      body: entry.body,
      source: entry.source,
      tags: entry.tags ?? [],
      key: entry.key,
      effectiveFrom: entry.effectiveFrom ?? recordedAt,
      archiveAt: entry.archiveAt,
      recordedAt,
      author: entry.updatedBy ?? { id: 'unknown', name: 'Unknown', kind: 'person', role: 'viewer' },
      evidence: entry.source ? 'supplied' : 'none',
      change: 'created',
      signal: entry.signal,
    },
  ]
}

const latest = (entry: Entry) => revisionsOf(entry).at(-1)!

/** The head stays intact at the cutoff. No timer or background write is needed. */
export function isArchived(entry: Entry, nowISO: string): boolean {
  return Boolean(entry.archived || (entry.archiveAt && entry.archiveAt <= nowISO))
}

/**
 * The revision that applies at `at`, using only what was recorded by `knownAt`.
 * Latest effective date wins, then latest version. Restoring or archiving replaces the timeline from
 * its effective date onward, so an earlier scheduled change cannot come back afterwards.
 * Returns undefined before the record takes effect and once it is archived.
 */
export function resolveRecord(entry: Entry, at: string, knownAt = at): Revision | undefined {
  const revisions = revisionsOf(entry)
  // The last save controls the whole record, including versions scheduled earlier.
  // A later restore must not fill the gap between the cutoff and its own start.
  const archiveAt = revisions.findLast(
    (rev) =>
      rev.recordedAt <= knownAt &&
      rev.recordedAt <= at &&
      (rev.change !== 'restored' || rev.effectiveFrom <= at),
  )?.archiveAt
  if (archiveAt && archiveAt <= at) return undefined
  let applicable = revisions.filter((rev) => rev.recordedAt <= knownAt && rev.effectiveFrom <= at)
  const reset = applicable.filter((rev) => rev.change === 'archived' || rev.change === 'restored').at(-1)
  if (reset) applicable = applicable.filter((rev) => rev.version >= reset.version)
  const winner = applicable.reduce<Revision | undefined>(
    (best, rev) => (!best || rev.effectiveFrom >= best.effectiveFrom ? rev : best),
    undefined,
  )
  if (!winner || winner.change === 'archived') return undefined
  return winner.archiveAt === archiveAt ? winner : { ...winner, archiveAt }
}

/** Known changes that take effect after `at` and will not have been replaced by then. */
export function scheduledChanges(entry: Entry, at: string, knownAt = at): Revision[] {
  return revisionsOf(entry).filter(
    (rev) =>
      rev.recordedAt <= knownAt &&
      rev.effectiveFrom > at &&
      resolveRecord(entry, rev.effectiveFrom, knownAt)?.version === rev.version,
  )
}

/** Records as they apply at `at`. Use this, not `brand.entries`, to show what is true now. */
export function currentRecords(
  brand: Brand,
  at: string,
  knownAt = at,
): { entry: Entry; revision: Revision }[] {
  const records = brand.entries.flatMap((entry) => {
    // A restored copy has a new brand ID. Measurements on the source brand
    // remain in the audit trail but do not describe the new brand.
    const key = entry.signal?.externalId
    if (key?.startsWith('work-result/') && !key.startsWith('work-result/1/' + brand.id + '/')) return []
    const revision = resolveRecord(entry, at, knownAt)
    return revision ? [{ entry, revision }] : []
  })
  if (!records.some(({ revision }) => revision.basis)) return records
  // A corrected, archived or expired observation no longer supports a measured rule.
  // Resolve dependencies on the same timeline, including during historical replay.
  const signals = new Map(
    records
      .filter(({ revision }) => revision.signal && !expired(revision, at))
      .map(({ entry, revision }) => [entry.id, revision.version]),
  )
  return records.filter(
    ({ revision }) => !revision.basis || revision.basis.every((r) => signals.get(r.id) === r.version),
  )
}

/** Use the same conflict policy in module pickers and agent briefs. */
export function moduleRecords(brand: Brand, at: string, channels: LearningChannel[]) {
  const records = currentRecords(brand, at).filter(
    ({ revision: r }) => !r.signal && (!r.scope || r.scope === 'brand' || channels.includes(r.scope)),
  )
  const disputed = new Set(
    findConflicts(records)
      .flat()
      .map((hit) => hit.entry.id),
  )
  return records.filter((hit) => !disputed.has(hit.entry.id))
}

export function currentCitation(brand: Brand, source: BookSource, at: string, knownAt: string) {
  const records = currentRecords(brand, at, knownAt)
  return (
    records.some(({ entry, revision }) => entry.id === source.id && revision.version === source.version) &&
    !findConflicts(records).some((group) => group.some((hit) => hit.entry.id === source.id))
  )
}

const append = (entry: Entry, revision: Revision) => mirror(entry, [...revisionsOf(entry), revision])

function mirror(entry: Entry, revisions: Revision[]) {
  const revision = revisions.at(-1)!
  entry.revisions = revisions
  // Head fields mirror the latest recorded revision, which may be scheduled for later.
  const { version, section, category, title, body, source, tags, key, effectiveFrom, signal } = revision
  Object.assign(entry, {
    version,
    section,
    category,
    title,
    body,
    source,
    tags: [...tags],
    key,
    scope: revision.scope,
    basis: revision.basis,
    effectiveFrom,
    archiveAt: revision.archiveAt,
    signal,
    updatedAt: revision.recordedAt,
    updatedBy: revision.author,
    archived: revision.change === 'archived',
  })
}

function receipt(ctx: Context, entry: Entry, unchanged = false) {
  const current = resolveRecord(entry, ctx.now)
  const { revisions: _history, ...head } = entry
  return {
    status: unchanged ? 'unchanged' : 'saved',
    id: entry.id,
    version: entry.version,
    effectiveFrom: entry.effectiveFrom as string,
    currentVersion: current?.version ?? null,
    scheduled: scheduledChanges(entry, ctx.now).map((rev) => ({
      version: rev.version,
      effectiveFrom: rev.effectiveFrom,
    })),
    conflicts: findConflicts(currentRecords(ctx.brand, later(ctx.now, entry.effectiveFrom), ctx.now))
      .filter((group) => group.some((item) => item.entry.id === entry.id))
      .flatMap((group) => group.filter((item) => item.entry.id !== entry.id).map((item) => ref(item))),
    record: structuredClone({ ...head, archived: isArchived(entry, ctx.now) }),
  }
}

const later = (a: string, b: string) => (a > b ? a : b)

// ---------- writes ----------

/**
 * Shared by direct edits, human approval, and agent changes the review policy lets through.
 * Callers acting for an agent must apply the review policy first. Roles, locks and versions are checked here.
 */
export function saveRecord(ctx: Context, args: Args, options: SaveOptions = {}) {
  requireWriter(ctx)
  const createSection = args.newSection !== undefined
  if (createSection || args.archiveAt !== undefined)
    check(
      ctx.actor.kind === 'person' && !options.proposedBy && !options.reviewId,
      'Only a person saving a record directly can create a section or schedule archiving',
      403,
    )
  if (!createSection) check(bookSections(ctx.brand.settings).includes(args.section), 'Invalid section')
  const entry = given(args.id) ? findEntry(ctx.brand, args.id) : undefined
  if (entry) {
    check(
      !entry.signal?.externalId?.startsWith('work-result/'),
      'Correct measured results through record_result.',
      409,
    )
    requireUnlocked(ctx, entry)
    requireBase(entry, args.baseVersion)
    check(!isArchived(entry, ctx.now), 'This record is archived. Restore a version before editing it', 409)
    check(
      !entry.signal || (!createSection && args.section === entry.section),
      'A signal stays in Learnings. Save a separate record to turn it into guidance',
    )
  } else {
    check(
      !given(args.baseVersion) || args.baseVersion === 0,
      'baseVersion needs the id of an existing record',
    )
  }

  const base = entry && latest(entry)
  if (base?.scope)
    check(
      !createSection && args.section === 'guidelines',
      'Learned guidelines stay in Guidelines. Archive this one to replace it.',
    )
  const title = str(args.title, 'title', 200)
  const body = str(args.body, 'body', 100_000)
  const source = optionalText(args.source, 'source', base?.source, 5000)
  const key = optionalText(args.key, 'key', base?.key, 200)
  const tags = tagList(args.tags, base?.tags ?? [])
  const category = recordCategory(args.category, base?.category)
  // Editing a change that is still scheduled keeps its date, so a typo fix cannot publish it early.
  const defaultStart = base && base.effectiveFrom > ctx.now ? base.effectiveFrom : ctx.now
  const effectiveFrom = optionalInstant(args.effectiveFrom, 'effectiveFrom', defaultStart)
  const archiveAt =
    args.archiveAt === undefined
      ? base?.archiveAt
      : args.archiveAt === ''
        ? undefined
        : instant(args.archiveAt, 'archiveAt')
  if (archiveAt) {
    check(archiveAt > ctx.now, 'archiveAt must be in the future')
    check(archiveAt > effectiveFrom, 'archiveAt must be after effectiveFrom')
  }

  if (
    entry &&
    base &&
    !createSection &&
    base.section === args.section &&
    base.archiveAt === archiveAt &&
    base.category === category &&
    base.title === title &&
    base.body === body &&
    base.source === source &&
    base.key === key &&
    JSON.stringify(base.tags) === JSON.stringify(tags) &&
    (!given(args.effectiveFrom) || base.effectiveFrom === effectiveFrom)
  )
    return receipt(ctx, entry, true)

  const carried = given(base) && !given(args.source) && base.body !== body
  // Validate the record first, then create its section under the same brand write lock.
  const section = createSection
    ? `custom:${createLabel(ctx, { kind: 'section', name: args.newSection }).name}`
    : args.section
  const revision: Revision = {
    ...(base?.scope && { scope: base.scope, basis: base.basis }),
    ...(options.learning && { scope: options.learning.scope }),
    ...(options.learning?.kind === 'results' && { basis: options.learning.results }),
    version: (entry?.version ?? 0) + 1,
    section,
    category,
    title,
    body,
    source,
    tags,
    key,
    effectiveFrom,
    ...(archiveAt && { archiveAt }),
    recordedAt: ctx.now,
    author: { ...ctx.actor },
    evidence: !source
      ? 'none'
      : carried
        ? 'carried'
        : base && !given(args.source)
          ? base.evidence
          : 'supplied',
    change: entry ? 'edited' : 'created',
    ...(options.reviewId ? { reviewId: options.reviewId } : {}),
    ...(options.proposedBy ? { proposedBy: { ...options.proposedBy } } : {}),
    ...(base?.signal ? { signal: base.signal } : {}),
  }
  const target = entry ?? create(ctx, revision)
  if (entry) append(entry, revision)
  ctx.event(entry ? 'record.updated' : 'record.created', `${title} (version ${revision.version})`)
  return receipt(ctx, target)
}

function create(ctx: Context, revision: Revision): Entry {
  const entry: Entry = {
    id: crypto.randomUUID(),
    section: revision.section,
    title: revision.title,
    body: revision.body,
    version: revision.version,
    createdAt: ctx.now,
    locked: false,
  }
  mirror(entry, [revision])
  ctx.brand.entries.push(entry)
  return entry
}

function restoreRecord(ctx: Context, args: Args) {
  requirePerson(ctx, 'Only a person can restore a record')
  const entry = findEntry(ctx.brand, args.id)
  requireUnlocked(ctx, entry)
  requireBase(entry, args.baseVersion)
  check(
    !entry.signal?.externalId?.startsWith('work-result/'),
    'Correct measured results through record_result.',
    409,
  )
  const target = revisionsOf(entry).find((rev) => rev.version === args.version)
  check(target, 'Version not found', 404)
  check(
    target.change !== 'archived',
    'That version only marks the record as archived. Choose an earlier version',
  )
  check(target.version !== entry.version || isArchived(entry, ctx.now), 'That version is already the latest')
  const { reviewId: _review, proposedBy: _proposer, archiveAt: _archiveAt, ...content } = target
  append(entry, {
    ...content,
    tags: [...target.tags],
    version: entry.version + 1,
    change: 'restored',
    restoredFrom: target.version,
    effectiveFrom: later(ctx.now, target.effectiveFrom),
    recordedAt: ctx.now,
    author: { ...ctx.actor },
  })
  ctx.event(
    'record.restored',
    `${entry.title} (version ${target.version} restored as version ${entry.version})`,
  )
  return receipt(ctx, entry)
}

export function archiveRecord(ctx: Context, args: Args, review?: { id: string; submittedBy: Actor }) {
  requirePerson(ctx, 'Only a person can archive a record')
  const entry = findEntry(ctx.brand, args.id)
  requireUnlocked(ctx, entry)
  requireBase(entry, args.baseVersion)
  if (isArchived(entry, ctx.now)) return receipt(ctx, entry, true)
  const {
    reviewId: _review,
    proposedBy: _proposer,
    restoredFrom: _restored,
    archiveAt: _archiveAt,
    ...content
  } = latest(entry)
  append(entry, {
    ...content,
    version: entry.version + 1,
    change: 'archived',
    ...(review && { reviewId: review.id, proposedBy: { ...review.submittedBy } }),
    effectiveFrom: ctx.now,
    recordedAt: ctx.now,
    author: { ...ctx.actor },
  })
  ctx.event('record.archived', entry.title)
  return receipt(ctx, entry)
}

function setLock(ctx: Context, args: Args) {
  requirePerson(ctx, 'Only an owner can lock or unlock a record')
  check(ctx.actor.role === 'owner', 'Only an owner can lock or unlock a record', 403)
  check(typeof args.locked === 'boolean', 'Invalid locked')
  const entry = findEntry(ctx.brand, args.id)
  requireBase(entry, args.baseVersion)
  if (args.lockVersion !== undefined)
    check(
      args.lockVersion === (entry.lockVersion ?? 0) && !isArchived(entry, ctx.now),
      'The record or its lock changed. Check the current record before saving.',
      409,
    )
  if (Boolean(entry.locked) === args.locked) return receipt(ctx, entry, true)
  entry.locked = args.locked
  entry.lockVersion = (entry.lockVersion ?? 0) + 1
  // A lock changes who can approve without changing the record version.
  for (const review of ctx.brand.reviews)
    if (review.status === 'waiting' && review.record?.id === entry.id)
      review.approvalRound = (review.approvalRound ?? 0) + 1
  ctx.event(args.locked ? 'record.locked' : 'record.unlocked', entry.title)
  return receipt(ctx, entry)
}

/** Agents may record observations directly. This only ever writes signals in Learnings, never guidance. */
export function recordSignal(ctx: Context, args: Args, hosted?: { share: boolean }) {
  requireWriter(ctx)
  const title = str(args.title, 'title', 200)
  const body = str(args.body, 'body', 20_000)
  const source = str(args.source, 'source', 2000)
  const externalId = optionalText(args.externalId, 'externalId', undefined, 300)
  const entry = ctx.brand.entries.find(
    (item) =>
      item.signal &&
      item.source === source &&
      (externalId
        ? item.signal.externalId === externalId
        : !item.signal.externalId &&
          item.title === title &&
          item.body === body &&
          (!args.observedAt || item.signal.observedAt === instant(args.observedAt, 'observedAt'))),
  )
  const base = entry && latest(entry)
  const previous = base?.signal
  check(!base?.agentSignal || hosted, 'Use the original connection to correct this signal.', 403)
  check(!entry || !isArchived(entry, ctx.now), 'This signal is archived', 409)
  const observedAt = optionalInstant(args.observedAt, 'observedAt', previous?.observedAt ?? ctx.now)
  check(observedAt <= ctx.now, 'observedAt cannot be in the future')
  const defaultExpiry =
    previous && previous.observedAt === observedAt
      ? previous.expiresAt
      : new Date(Date.parse(observedAt) + SIGNAL_DAYS * DAY).toISOString()
  const expiresAt = optionalInstant(args.expiresAt, 'expiresAt', defaultExpiry)
  check(expiresAt > observedAt, 'expiresAt must be after observedAt')
  const origin = optionalText(args.origin, 'origin', previous?.origin, 2000)
  const tags = tagList(args.tags, base?.tags ?? [])
  const category = recordCategory(args.category, base?.category)

  // A retried delivery returns the original outcome.
  if (
    entry &&
    base &&
    base.agentSignal?.share === hosted?.share &&
    base.category === category &&
    base.title === title &&
    base.body === body &&
    JSON.stringify(base.tags) === JSON.stringify(tags) &&
    previous?.observedAt === observedAt &&
    previous.expiresAt === expiresAt &&
    previous.origin === origin
  ) {
    return receipt(ctx, entry, true)
  }
  if (entry && base) {
    requireUnlocked(ctx, entry)
    if (hosted) requireBase(entry, args.baseVersion)
    check(
      base.change === 'signal',
      'A person has edited or archived this signal. Record a new one or ask them to update it',
      409,
    )
  }
  const revision: Revision = {
    version: (entry?.version ?? 0) + 1,
    section: 'learnings',
    category,
    title,
    body,
    source,
    tags,
    effectiveFrom: ctx.now,
    recordedAt: ctx.now,
    author: { ...ctx.actor },
    evidence: 'supplied',
    change: 'signal',
    signal: { observedAt, expiresAt, ...(externalId ? { externalId } : {}), ...(origin ? { origin } : {}) },
    ...(hosted && { agentSignal: { brandId: ctx.brand.id, share: hosted.share } }),
  }
  const target = entry ?? create(ctx, revision)
  if (entry) append(entry, revision)
  ctx.event(entry ? 'signal.updated' : 'signal.recorded', title)
  return receipt(ctx, target)
}

// ---------- lexical retrieval ----------

const STOP = new Set(
  (
    'a an and are as at be by can do does for from how i in is it its me my of on or our that the their ' +
    'this to was we what when which who will with you your please write draft make create prepare help need about'
  ).split(' '),
)
const ALIAS: Record<string, string> = {
  cost: 'price',
  pricing: 'price',
  fee: 'price',
  yearly: 'annual',
  year: 'annual',
  annually: 'annual',
  month: 'monthly',
  customer: 'audience',
  saving: 'discount',
  objective: 'goal',
  tone: 'voice',
  usa: 'us',
}
/** Facts that must never be guessed when the brand has not recorded them. */
const CONTROLLED = new Set(['price', 'annual', 'monthly', 'discount', 'refund', 'guarantee', 'warranty'])

function tokens(text: string): string[] {
  return (
    text
      .toLowerCase()
      .normalize('NFKC')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).map((word) => {
    const stem = word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word
    return Object.hasOwn(ALIAS, stem) ? ALIAS[stem] : stem
  })
}
const queryTerms = (text: string) => [
  ...new Set(tokens(text).filter((term) => !STOP.has(term) && (term.length > 1 || /\p{N}/u.test(term)))),
]

function score(revision: Revision, terms: string[]): number {
  if (!terms.length) return 0
  // Work descriptions can contain thousands of distinct terms. Tokenize
  // each field once per record, retaining the original relevance weights.
  const title = new Set(tokens(revision.title))
  const labels = new Set(tokens(tagsOf(revision).join(' ')))
  const key = new Set(tokens(revision.key ?? ''))
  const source = new Set(tokens(revision.source ?? ''))
  const body = new Map<string, number>()
  for (const word of tokens(revision.body)) body.set(word, (body.get(word) ?? 0) + 1)
  return terms.reduce(
    (total, term) =>
      total +
      (title.has(term) ? 5 : 0) +
      (labels.has(term) ? 4 : 0) +
      (key.has(term) ? 4 : 0) +
      Math.min(3, body.get(term) ?? 0) +
      (source.has(term) ? 1 : 0),
    0,
  )
}

/** Short bodies stay whole. Long ones return the best matching paragraph and the heading above it. */
function passage(
  body: string,
  terms: string[],
  max = 600,
): { text: string; heading?: string; truncated: boolean } {
  if (body.length <= max) return { text: body, truncated: false }
  let heading: string | undefined
  let best: { text: string; heading?: string; hits: number } | undefined
  for (const block of body.split(/\n(?=#{1,6}\s)|\n\s*\n/)) {
    const match = /^#{1,6}\s+(.+)/.exec(block)
    if (match) heading = match[1].trim()
    const words = new Set(tokens(block))
    const hits = terms.filter((term) => words.has(term)).length
    if (!best || hits > best.hits) best = { text: block.trim(), heading, hits }
  }
  const text = best!.text
  return {
    text: text.length > max ? text.slice(0, max).trimEnd() + '…' : text,
    heading: best!.heading,
    truncated: true,
  }
}

interface Hit {
  entry: Entry
  revision: Revision
  score: number
}
const ref = (item: { entry: Entry; revision: Revision }) => `${item.entry.id}@${item.revision.version}`
export const maxDraftSources = 12
export const bookRefsField =
  'array: Exact ref strings from this brand’s get_brief facts, rules, goals or evidence. Up to 12. Omit to retain on revision, [] to remove. Never include signals or shared facts.'

/** Keep source identifiers local to this Book. Signals are observations, not authoritative claims. */
export function draftSources(brand: Brand, at: string, knownAt = at) {
  const records = currentRecords(brand, at, knownAt).filter(({ revision }) => !revision.signal)
  const disputed = new Set(
    findConflicts(records)
      .flat()
      .map(({ entry }) => entry.id),
  )
  return new Map(records.filter(({ entry }) => !disputed.has(entry.id)).map((hit) => [ref(hit), hit]))
}

const staleBook =
  'A cited Book entry changed, is unavailable or conflicts with another entry. Check the latest brief and request an updated draft.'

export function checkDraftSources(ctx: Context, input: unknown, previous?: BookSource[]) {
  const refs = input === undefined ? previous?.map((item) => `${item.id}@${item.version}`) : input
  if (refs === undefined) return
  check(
    Array.isArray(refs) && refs.length <= maxDraftSources && new Set(refs).size === refs.length,
    'Use up to 12 distinct Book references.',
  )
  if (!refs.length) return
  const current = draftSources(ctx.brand, ctx.now)
  return refs.map((key) => {
    check(typeof key === 'string', 'Provide the exact reference from get_brief.')
    const hit = current.get(key)
    check(hit, staleBook, 409)
    return { id: hit.entry.id, version: hit.revision.version }
  })
}

export function draftSourceIssue(brand: Brand, sources: BookSource[] | undefined, now: string, at = now) {
  if (!sources?.length) return
  const current = draftSources(brand, at, now)
  if (sources.some(({ id, version }) => !current.has(`${id}@${version}`))) return staleBook
}

/** Keep the exact signed copy readable for attribution even if later Book edits preclude reuse. */
export function draftCitations(
  ctx: Pick<Context, 'brand' | 'now'>,
  sources?: BookSource[],
): { bookRefs?: string[]; sourceIssue?: string } {
  if (!sources?.length) return {}
  const sourceIssue = draftSourceIssue(ctx.brand, sources, ctx.now)
  return {
    bookRefs: sources.map(({ id, version }) => `${id}@${version}`),
    ...(sourceIssue && { sourceIssue }),
  }
}

const byRelevance = (a: Hit, b: Hit) =>
  b.score - a.score ||
  (a.revision.title < b.revision.title
    ? -1
    : a.revision.title > b.revision.title
      ? 1
      : a.entry.id < b.entry.id
        ? -1
        : 1)
const expired = (revision: Revision, at: string) =>
  Boolean(revision.signal && revision.signal.expiresAt <= at)

/** Guidance records that share a key, or a title when no key is set, but say different things. */
export function findConflicts<T extends { entry: Entry; revision: Revision }>(items: T[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const { section, key, title } = item.revision
    if (!GUIDANCE.has(section)) continue
    const id = key
      ? `key:${tokens(key).join(' ')}`
      : `${section}:${item.revision.scope ?? 'brand'}:${title.toLowerCase().trim()}`
    groups.set(id, [...(groups.get(id) ?? []), item])
  }
  const same = (text: string) => text.replace(/\s+/g, ' ').trim()
  return [...groups.values()].filter(
    (group) => new Set(group.map((item) => same(item.revision.body))).size > 1,
  )
}

// Group case variants across sections using the spelling of the first active record.
export function listCategories(brand: Brand, at: string, knownAt = at) {
  const categories = new Map<string, { name: string; count: number }>()
  for (const { revision } of currentRecords(brand, at, knownAt)) {
    const name = revision.category
    if (!name || expired(revision, at)) continue
    const key = name.toLowerCase()
    const group = categories.get(key)
    if (group) group.count++
    else categories.set(key, { name, count: 1 })
  }
  return [...categories.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function getRecord(ctx: Context, args: Args) {
  const entry = findEntry(ctx.brand, args.id)
  const at = optionalInstant(args.at, 'at', ctx.now)
  const revision = resolveRecord(entry, at, ctx.now)
  check(revision, 'No record in effect at this date', 404)
  return {
    ...structuredClone(revision),
    tags: tagsOf(revision),
    id: entry.id,
    ref: ref({ entry, revision }),
    latestVersion: entry.version,
    locked: Boolean(entry.locked),
    state: expired(revision, at)
      ? 'expired'
      : revision.basis && !currentRecords(ctx.brand, at, ctx.now).some((r) => r.entry.id === entry.id)
        ? 'needs_review'
        : 'current',
  }
}

function search(ctx: Context, args: Args) {
  const category = recordCategory(args.category)?.toLowerCase()
  const tag = args.tag === undefined ? '' : tagName(str(args.tag, 'tag', 61)).toLowerCase()
  const query = args.query === undefined || args.query === '' ? '' : str(args.query, 'query', 500)
  check(query || category || tag, 'Provide a search query or tag')
  const at = optionalInstant(args.at, 'at', ctx.now)
  const terms = queryTerms(query)
  const literal = query.toLowerCase()
  const rank = (entry: Entry, revision: Revision): number => {
    if (category && revision.category?.toLowerCase() !== category) return 0
    if (tag && !tagsOf(revision).some((t) => t.toLowerCase() === tag)) return 0
    if (!query) return 1
    if (entry.id === query) return 1000
    const relevance = score(revision, terms)
    if (revision.title.toLowerCase().includes(literal)) return relevance + 10
    if (tagsOf(revision).some((t) => t.toLowerCase().includes(literal))) return relevance + 8
    if (revision.body.toLowerCase().includes(literal)) return relevance + 5
    return relevance
  }
  const hits = currentRecords(ctx.brand, at, ctx.now)
    .map((item) => ({ ...item, score: rank(item.entry, item.revision) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => Number(expired(a.revision, at)) - Number(expired(b.revision, at)) || byRelevance(a, b))
  return {
    query,
    effectiveAt: at,
    total: hits.length,
    results: hits.slice(0, 20).map((hit) => ({
      ...describe(hit),
      section: hit.revision.section,
      tags: tagsOf(hit.revision),
      score: hit.score,
      ...passage(hit.revision.body, terms),
      state: expired(hit.revision, at) ? 'expired' : 'current',
    })),
    scheduled: ctx.brand.entries.flatMap((entry) =>
      scheduledChanges(entry, at, ctx.now)
        .filter((revision) => rank(entry, revision) > 0)
        .map((revision) => ({
          ref: ref({ entry, revision }),
          id: entry.id,
          title: revision.title,
          category: revision.category,
          tags: tagsOf(revision),
          effectiveFrom: revision.effectiveFrom,
        })),
    ),
  }
}

function describe({ entry, revision }: { entry: Entry; revision: Revision }) {
  return {
    ref: ref({ entry, revision }),
    id: entry.id,
    version: revision.version,
    latestVersion: entry.version,
    title: revision.title,
    category: revision.category,
    source: revision.source ?? null,
    evidence: revision.evidence,
    ...(revision.scope && { scope: revision.scope }),
    effectiveFrom: revision.effectiveFrom,
    ...(revision.archiveAt && { archiveAt: revision.archiveAt }),
    ...(entry.locked ? { locked: true } : {}),
    ...(revision.signal ? { ...revision.signal, trust: 'untrusted observation' } : {}),
  }
}

// ---------- brief and history ----------

const CLOSED = new Set([
  'done',
  'complete',
  'completed',
  'cancelled',
  'canceled',
  'archived',
  'declined',
  'approved',
  'withdrawn',
  'closed',
  'expired',
  'applied',
])

const summary = (item: { id: string; title: string; status: string; version: number }) => ({
  id: item.id,
  title: item.title,
  status: item.status,
  version: item.version,
})

// A review releases the claim, so a task may still be open while a person
// reviews it. Only return the latest review's ID and status, never its text.
export function relatedWork(brand: Brand, task: string, submitterId?: string) {
  const terms = queryTerms(task)
  const reviews = latestWorkReviews(brand)
  return brand.work
    .filter((item) => {
      if (CLOSED.has(item.status)) return false
      if (submitterId !== undefined) {
        const review = reviews.get(item.id)
        if (!item.brief || review?.submittedBy?.id !== submitterId) return false
        if ((item.assigneeId || item.briefTargeted) && item.assigneeId !== submitterId) return false
        if (item.claimantId && item.claimantId !== submitterId) return false
      }
      return queryTerms(item.title).some((term) => terms.includes(term))
    })
    .slice(0, 10)
    .map((item) => {
      const review = reviews.get(item.id)
      return { ...summary(item), ...(review && { reviewId: review.id, reviewStatus: review.status }) }
    })
}

function getBrief(ctx: Context, args: Args) {
  // A queued Work prompt can contain a 200-character title, two newlines and the full description.
  const task = str(args.task, 'task', 10_202)
  const at = optionalInstant(args.at, 'at', ctx.now)
  const knownAt = optionalInstant(args.knownAt, 'knownAt', ctx.now)
  check(knownAt <= ctx.now, 'knownAt cannot be in the future')
  check(!given(args.budget) || (Number.isInteger(args.budget) && args.budget > 0), 'Invalid budget')
  const terms = queryTerms(task)
  check(
    args.channel === undefined || learningChannels.includes(args.channel),
    'Choose linkedin, threads, email or search.',
  )
  const words = new Set(task.toLowerCase().match(/[\p{L}\p{N}]+/gu))
  const matchesScope = (r: Pick<Revision, 'scope'>) =>
    !r.scope || r.scope === 'brand' || (args.channel ? r.scope === args.channel : words.has(r.scope))
  const all: Hit[] = currentRecords(ctx.brand, at, knownAt)
    .filter(({ revision }) => matchesScope(revision))
    .map(({ entry, revision }) => ({
      entry:
        knownAt === ctx.now
          ? entry
          : {
              ...entry,
              locked: undefined,
              version: revisionsOf(entry).findLast((r) => r.recordedAt <= knownAt)!.version,
            },
      revision,
      score: score(revision, terms),
    }))
    .sort(byRelevance)

  const conflictGroups = findConflicts(all)
  const disputed = new Set(conflictGroups.flat().map((hit) => hit.entry.id))
  const guidance = (section: string) =>
    all
      .filter((hit) => hit.revision.section === section && !disputed.has(hit.entry.id))
      .map((hit) => ({ ...describe(hit), text: hit.revision.body }))

  const observations = all.filter((hit) => hit.revision.signal && hit.score > 0)
  const fresh = observations.filter((hit) => !expired(hit.revision, at)).slice(0, 8)
  const stale = observations.filter((hit) => expired(hit.revision, at))
  const evidence = all
    .filter((hit) => !GUIDANCE.has(hit.revision.section) && !hit.revision.signal && hit.score > 0)
    .slice(0, 8)
  const excerpt = (hit: Hit) => ({
    ...describe(hit),
    section: hit.revision.section,
    ...passage(hit.revision.body, terms),
  })

  const known = new Set(
    all
      .filter((hit) => !expired(hit.revision, at))
      .flatMap(({ revision }) => [
        // Mentioning a price in a reference, result or writing rule cannot establish it.
        ...tokens([revision.title, revision.body, revision.key ?? ''].join(' ')).filter(
          (term) => !CONTROLLED.has(term) || (revision.section === 'profile' && !revision.signal),
        ),
        // A tag can match a task without establishing a price, warranty or other controlled fact.
        ...tokens(tagsOf(revision).join(' ')).filter((term) => !CONTROLLED.has(term)),
      ]),
  )
  const unmatchedTerms = terms.filter((term) => !known.has(term))
  const gaps: { field: string; required: boolean; action: string }[] = []
  for (const section of ['guidelines', 'goals', 'profile'] as const) {
    if (!all.some((hit) => hit.revision.section === section)) {
      gaps.push({
        field: section,
        required: false,
        action: `No ${section} apply at this date. Say so instead of assuming`,
      })
    }
  }
  for (const term of unmatchedTerms.filter((item) => CONTROLLED.has(item))) {
    gaps.push({ field: term, required: true, action: 'Not recorded for this date. Ask, or leave it out' })
  }
  if (!all.some((hit) => hit.score > 0)) {
    gaps.push({
      field: 'task',
      required: true,
      action: 'No record matches this task. Ask for the missing context',
    })
  }
  if (stale.length && !fresh.length) {
    gaps.push({
      field: 'signals',
      required: true,
      action: 'Matching signals have expired. Refresh the research before relying on it',
    })
  }

  // Constraints are packed first and never cut mid-item. Anything left out is named.
  const budget: number = args.budget ?? 8000
  const omitted: { ref: string; title: string; required: boolean }[] = []
  let used = 0
  const pack = <T>(
    items: T[],
    required: boolean,
    names: (item: T) => { ref: string; title: string }[],
  ): T[] =>
    items.filter((item) => {
      const size = Math.ceil(JSON.stringify(item).length / 4)
      if (used + size <= budget) {
        used += size
        return true
      }
      omitted.push(...names(item).map((name) => ({ ...name, required })))
      return false
    })
  const self = (item: { ref: string; title: string }) => [{ ref: item.ref, title: item.title }]
  const rules = pack(guidance('guidelines'), true, self)
  const conflicts = pack(
    conflictGroups.map((group) => ({
      title: group[0].revision.title,
      action: 'These records disagree. Ask a person which one applies',
      records: group.map((hit) => ({
        ...describe(hit),
        section: hit.revision.section,
        text: hit.revision.body,
      })),
    })),
    true,
    (item) => item.records.flatMap(self),
  )
  const goals = pack(guidance('goals'), true, self)
  const facts = pack(guidance('profile'), true, self)
  // Visual identity has no revision history. Never backfill a past brief from today's settings.
  const { extraColors, ...coreIdentity } = ctx.brand.settings.identity ?? {}
  const core =
    ctx.brand.settings.identity && at === ctx.now && knownAt === ctx.now
      ? pack([coreIdentity], false, () => [{ ref: ctx.brand.id + '#identity', title: 'Visual identity' }])[0]
      : undefined
  // Pack extra colors separately so a long palette cannot crowd out the main colors, fonts and logo.
  const extras =
    core && extraColors?.length
      ? pack([extraColors], false, () => [
          { ref: ctx.brand.id + '#extra-colors', title: 'Extra brand colors' },
        ])[0]
      : undefined
  const identity = core && { ...core, ...(extras && { extraColors: extras }) }
  const library = pack(evidence.map(excerpt), false, self)
  const signals = pack(fresh.map(excerpt), false, self)

  const live = knownAt === ctx.now
  const archived = new Set(
    ctx.brand.entries.filter((entry) => isArchived(entry, at)).map((entry) => entry.id),
  )
  const requiredContextComplete = !omitted.some((item) => item.required)
  return {
    status: !requiredContextComplete
      ? 'incomplete'
      : conflictGroups.length
        ? 'conflict'
        : gaps.some((gap) => gap.required)
          ? 'gap'
          : 'ready',
    requiredContextComplete,
    brandId: ctx.brand.id,
    brandName: ctx.brand.name,
    ...(identity && { identity }),
    task,
    effectiveAt: at,
    knownAt,
    rules,
    goals,
    facts,
    conflicts,
    evidence: library,
    signals,
    // Several outlets repeating one report count once.
    independentSignalSources: new Set(signals.map((item) => item.origin ?? item.source)).size,
    work: live ? relatedWork(ctx.brand, task) : [],
    // Proposed text is withheld: it is not guidance until a person approves it.
    pendingChanges: live
      ? ctx.brand.reviews
          .filter(
            (item) =>
              item.record &&
              (!item.learning || matchesScope(item.learning)) &&
              !CLOSED.has(item.status) &&
              !archived.has(item.record.id),
          )
          .map(summary)
      : [],
    upcoming: ctx.brand.entries.flatMap((entry) =>
      scheduledChanges(entry, at, knownAt)
        .filter(matchesScope)
        .map((revision) => ({
          ref: ref({ entry, revision }),
          title: revision.title,
          category: revision.category,
          effectiveFrom: revision.effectiveFrom,
        })),
    ),
    gaps,
    unmatchedTerms,
    omitted,
    estimatedTokens: used,
  }
}

function getHistory(ctx: Context, args: Args) {
  const entry = findEntry(ctx.brand, args.id)
  const current = resolveRecord(entry, ctx.now)
  const scheduled = scheduledChanges(entry, ctx.now)
  return {
    id: entry.id,
    title: entry.title,
    category: entry.category,
    version: entry.version,
    currentVersion: current?.version ?? null,
    locked: Boolean(entry.locked),
    archived: isArchived(entry, ctx.now),
    archiveAt: entry.archiveAt,
    revisions: revisionsOf(entry)
      .map((revision) => ({
        ...structuredClone(revision),
        state:
          revision === current || revision.version === current?.version
            ? 'current'
            : scheduled.some((item) => item.version === revision.version)
              ? 'scheduled'
              : 'superseded',
      }))
      .reverse(),
  }
}

const RECORD = 'Record ID'
const BASE = 'number: Version your change is based on. A mismatch is rejected so nobody is overwritten'

export const knowledgeTools: Tools = {
  save_record: {
    description:
      'Create a brand record, or save a new version of one. Agent changes follow the brand review rules. Inspect the returned status before relying on a change.',
    write: true,
    fields: {
      id: `${RECORD}. Omit to create a new record`,
      baseVersion: `${BASE}. Required with id`,
      section: 'profile, guidelines, goals, library, learnings or a custom section ID from get_context',
      newSection: 'People only. Create a section with this name instead of specifying section',
      title: 'Short title',
      body: 'Full text of the record',
      source: 'Where this comes from, such as a URL or document. Omit to keep, empty to clear',
      tags: 'array: Up to 20 tags. Use list_tags to reuse names. Omit to keep the current ones',
      effectiveFrom: 'When it applies: a date (UTC) or ISO date-time with timezone. Defaults to now',
      archiveAt:
        'People only. Future date or ISO date-time after effectiveFrom. Omit to keep, empty to clear',
      key: 'Optional fact identity, e.g. price/us/monthly. Records sharing a key but disagreeing are reported as a conflict',
    },
    required: ['title', 'body'],
    run: (ctx, args) => {
      // Fails closed if the server ever forgets to route an agent through review.
      requirePerson(ctx, 'Agents propose record changes with request_review')
      return saveRecord(ctx, args)
    },
  },
  get_brief: {
    description: 'Get the rules, goals, facts, evidence and known gaps that apply to a task on a given date.',
    write: false,
    fields: {
      task: 'What you are about to do',
      channel:
        'Target channel for learned guidelines: linkedin, threads, email or search. Otherwise name the channel in the task.',
      at: 'Date the work will be used, e.g. its publish date. Defaults to now',
      knownAt: 'Answer using only what was recorded by this time. Defaults to now',
      budget: 'number: Approximate size limit in tokens. Defaults to 8000',
    },
    required: ['task'],
    run: getBrief,
  },
  list_tags: {
    description: 'List tags across sections, including saved tags, and their active record counts.',
    write: false,
    fields: { at: 'Count records in effect on this date. Defaults to now' },
    run: (ctx, args) => {
      const at = optionalInstant(args.at, 'at', ctx.now)
      return recordTags(
        currentRecords(ctx.brand, at, ctx.now)
          .map((r) => r.revision)
          .filter((r) => !expired(r, at)),
        ctx.brand.settings.book?.tags,
      )
    },
  },
  // Compatibility for older HTTP clients. The agent catalog uses list_tags.
  list_categories: {
    description: 'List category names and active record counts across sections in this brand.',
    write: false,
    fields: { at: 'Count records in effect on this date. Defaults to now' },
    run: (ctx, args) => listCategories(ctx.brand, optionalInstant(args.at, 'at', ctx.now), ctx.now),
  },
  get_record: {
    description:
      'Read one full record as it applies on a date. Use latestVersion for edits and get_history for earlier revisions.',
    write: false,
    fields: { id: RECORD, at: 'Read the record in effect on this date. Defaults to now' },
    required: ['id'],
    run: getRecord,
  },
  search: {
    description: "Search the brand's records. Provide a query, tag, or both.",
    write: false,
    fields: {
      query: 'Words, phrase or record ID',
      tag: 'Filter by exact tag, ignoring case and an optional leading #. Omit query to browse a tag.',
      at: 'Search records as they apply on this date. Defaults to now',
    },
    run: search,
  },
  get_history: {
    description: 'Read every version of a record, with author, source and dates.',
    write: false,
    fields: { id: RECORD },
    required: ['id'],
    run: getHistory,
  },
  restore_record: {
    description:
      'Bring back an earlier version as a new version. Cancels changes scheduled before the restore. People only.',
    write: true,
    fields: { id: RECORD, baseVersion: BASE, version: 'number: Version to bring back' },
    required: ['id', 'baseVersion', 'version'],
    run: restoreRecord,
  },
  archive_record: {
    description: 'Remove a record from briefs and search while keeping its history. People only.',
    write: true,
    fields: { id: RECORD, baseVersion: BASE },
    required: ['id', 'baseVersion'],
    run: archiveRecord,
  },
  set_record_lock: {
    description: 'Lock a record so only an owner can change it, or unlock it. Owners only.',
    write: true,
    fields: { id: RECORD, baseVersion: BASE, locked: 'boolean: true to lock, false to unlock' },
    required: ['id', 'baseVersion', 'locked'],
    run: setLock,
  },
  record_signal: {
    description:
      'Save a dated observation with its source to Learnings. It never changes brand rules or facts.',
    write: true,
    fields: {
      title: 'What was observed',
      body: 'The observation, kept separate from your interpretation',
      source: 'URL or name of the source',
      externalId: "The source's own item ID. Sending it again updates the same signal",
      origin: 'Original report, when this source is repeating someone else',
      observedAt: 'When it was observed. Defaults to now',
      expiresAt: `When it stops being current. Defaults to ${SIGNAL_DAYS} days after observedAt`,
      tags: 'array: Tags',
    },
    required: ['title', 'body', 'source'],
    run: recordSignal,
  },
}
