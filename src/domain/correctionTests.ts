import { correction, corrections } from './learning.js'
import { requireDecisionMaker } from './reviews.js'
import { check, str, type Actor, type Brand, type Review, type Tools, type Work } from './types.js'

// A chat draft has no reliable publication channel. Never guess it from the title.
export const testScopes = ['brand', 'brain', 'linkedin', 'threads', 'search'] as const
export type TestScope = (typeof testScopes)[number]
export const scopeLabels: Record<TestScope, string> = {
  brand: 'Whole brand',
  brain: 'Brain drafts',
  linkedin: 'LinkedIn',
  threads: 'Threads',
  search: 'Search',
}
export type CorrectionTest = {
  id: string
  reviewId: string
  reviewVersion: number
  createdAt: string
  scope: TestScope
  phrase: string
  example: string
}
export const maxCorrectionTests = 100
export function correctionTests(brand: Brand): CorrectionTest[] {
  return brand.settings.correctionTests ?? []
}

export function draftChannel(review: Review, task?: Work) {
  if (review.kind !== 'content' || review.record || task?.search?.simulated) return
  if (review.social) {
    const platform = review.social.platform
    if (platform === 'linkedin' || platform === 'threads') return platform
    return
  }
  if (task?.search || review.searchStages) return 'search'
  return 'brain'
}

// An accepted revision can follow a request for changes. The rejected text is
// the snapshot at that decision, never the reviewer's comment or the new copy.
export function rejectedCopy(review: Review): string | undefined {
  const edit = correction(review)
  if (!edit) return
  if (review.status !== 'approved') return review.body
  if (edit.before) return edit.before
  const request = review.decisions.findLast((d: { decision: string }) => d.decision === 'changes_requested')
  return request && review.revisions.find((v: { version: number }) => v.version === request.version + 1)?.body
}

const normalize = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
const word = /[\p{L}\p{N}\p{M}_]/u
// Treat user input literally, including punctuation and regular expression characters.
function contains(text: string, phrase: string) {
  const needle = normalize(phrase)
  if (!needle) return false
  let i = text.indexOf(needle)
  while (i !== -1) {
    const end = i + needle.length
    if (
      !(word.test(needle[0]) && i > 0 && word.test(text[i - 1])) &&
      !(word.test(needle[needle.length - 1]) && end < text.length && word.test(text[end]))
    )
      return true
    i = text.indexOf(needle, i + 1)
  }
  return false
}

export function checkCopy(tests: CorrectionTest[], channel: TestScope, body: string) {
  const text = normalize(body)
  return tests.filter((t) => (t.scope === 'brand' || channel === t.scope) && contains(text, t.phrase))
}

export const correctionTestTools: Tools = {
  save_correction_test: {
    description: 'Save a reviewer phrase check from the current correction.',
    fields: {
      reviewId: 'Review ID',
      reviewVersion: 'number:Current review version',
      scope: 'Channel',
      phrase: 'Rejected phrase',
      example: 'Positive example',
    },
    required: ['reviewId', 'reviewVersion', 'scope', 'phrase', 'example'],
    write: true,
    run(ctx, args) {
      requireDecisionMaker(ctx, 'decide')
      const { brand } = ctx
      const review = corrections(brand).find(
        (r) => r.id === args.reviewId && r.version === args.reviewVersion,
      )
      const rejected = review && rejectedCopy(review)
      check(review && rejected, 'Feedback changed. Reopen this correction.', 409)
      const { scope } = args
      check(testScopes.includes(scope), 'Choose a valid scope.')
      const phrase = str(args.phrase, 'phrase', 160)
      const example = str(args.example, 'example', 400)
      check(
        normalize(phrase) && contains(normalize(rejected), phrase),
        'Choose an exact phrase from the rejected text.',
      )
      check(!contains(normalize(example), phrase), 'Use an example without the rejected phrase.')
      const tests = correctionTests(brand)
      check(
        !tests.some(
          (t) =>
            normalize(t.phrase) === normalize(phrase) &&
            (scope === 'brand' || t.scope === 'brand' || t.scope === scope),
        ),
        'This phrase is already checked in that scope.',
        409,
      )
      check(tests.length < maxCorrectionTests, 'Remove an existing test before saving another.', 409)
      const test: CorrectionTest = {
        id: crypto.randomUUID(),
        reviewId: review.id,
        reviewVersion: review.version,
        createdAt: ctx.now,
        scope,
        phrase,
        example,
      }
      brand.settings.correctionTests = [test, ...tests]
      ctx.event('learning.test_saved', scopeLabels[test.scope])
      return { id: test.id }
    },
  },
  remove_correction_test: {
    description: 'Stop checking a phrase in Reviews.',
    write: true,
    fields: { id: 'Test ID' },
    required: ['id'],
    run(ctx, args) {
      requireDecisionMaker(ctx, 'decide')
      const tests = correctionTests(ctx.brand)
      const test = tests.find((t) => t.id === args.id)
      check(test, 'This test has already been removed.', 409)
      ctx.brand.settings.correctionTests = tests.filter((t) => t !== test)
      ctx.event('learning.test_removed', scopeLabels[test.scope])
      return { id: test.id }
    },
  },
}

// Count one initial submission per review, even after a person rewrites it.
// Pending copy can repeat a phrase, but has no first-pass outcome until a decision.
export function correctionStats(brand: Brand) {
  const tests = correctionTests(brand)
  const work = new Map(brand.work.map((w) => [w.id, w]))
  const groups = new Map<
    string,
    {
      agent: Actor
      channel: TestScope
      checked: number
      repeated: number
      decided: number
      firstPass: number
    }
  >()
  const hits = new Map<string, number>()
  for (const review of brand.reviews) {
    if (!['waiting', 'approved', 'changes_requested', 'declined'].includes(review.status)) continue
    const channel = draftChannel(review, work.get(review.workId))
    const initial = review.revisions[0] ?? review
    const agent = initial.submittedBy
    if (!channel || agent?.kind !== 'agent') continue
    const active = tests.filter(
      (t) =>
        t.reviewId !== review.id &&
        review.createdAt >= t.createdAt &&
        (t.scope === 'brand' || t.scope === channel),
    )
    if (!active.length) continue
    const id = JSON.stringify([agent.id, channel])
    const group = groups.get(id) ?? { agent, channel, checked: 0, repeated: 0, decided: 0, firstPass: 0 }
    group.checked++
    const matches = checkCopy(active, channel, initial.body)
    for (const test of matches) hits.set(test.id, (hits.get(test.id) ?? 0) + 1)
    if (matches.length) group.repeated++
    const first = review.decisions.find(
      (d: { partial?: boolean; actor: Actor }) => !d.partial && d.actor.kind === 'person',
    )
    if (first) {
      group.decided++
      if (first.decision === 'approved' && !review.revisions.length) group.firstPass++
    }
    groups.set(id, group)
  }
  return { groups: [...groups.values()], hits }
}
