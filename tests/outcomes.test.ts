import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '../src/domain/empty'
import { knowledgeTools, revisionsOf, saveRecord } from '../src/domain/knowledge'
import { checkResultRetry, outcomeTools, recordResult, reviewResults } from '../src/domain/outcomes'
import { reviewTools } from '../src/domain/reviews'
import type { Actor, Context, Review } from '../src/domain/types'
import { workTools } from '../src/domain/work'
import { exportBrand, importBrand } from '../src/server/archive'
import { agentTools, tools } from '../src/server/catalog'
import { buildMcpCatalog } from '../src/server/mcpCatalog'

const owner: Actor = { id: 'owner', name: 'Owner', kind: 'person', role: 'owner' }
const editor: Actor = { id: 'editor', name: 'Reviewer', kind: 'person', role: 'editor' }
const agent: Actor = { id: 'writer', name: 'Reporter', kind: 'agent', role: 'editor' }
const observed = {
  channel: 'linkedin',
  publicationId: 'post-12',
  publishedAt: '2026-05-02',
  metric: 'Bookings',
  count: 0,
  source: 'Provider export 42',
  windowStart: '2026-05-02',
  windowEnd: '2026-05-08',
}
function setup() {
  const brand = empty('Rose')
  const ctx: Context = {
    brand,
    actor: owner,
    now: '2026-05-01T12:00:00.000Z',
    reviewers: [owner, editor],
    event(action, detail) {
      brand.events.push({ id: crypto.randomUUID(), at: ctx.now, actor: ctx.actor, action, detail })
    },
  }
  const work = workTools.create_work.run(ctx, { title: 'Tasting launch' })
  workTools.claim_work.run(ctx, work)
  workTools.update_work.run(ctx, { ...work, action: 'request_review', output: 'First draft' })
  const review = brand.reviews[0]
  reviewTools.edit_review.run(ctx, { id: review.id, version: review.version, body: 'Reserve a tasting.' })
  return { ctx, brand, review, work }
}

function approve(ctx: Context, review: Review) {
  reviewTools.decide_review.run(ctx, { id: review.id, version: review.version, decision: 'approved' })
  ctx.now = '2026-05-10T12:00:00.000Z'
  return { ...observed, reviewId: review.id, reviewVersion: review.version }
}

test('only the settled human decision identifies the approved text, including after completion', () => {
  const { ctx, brand, review, work } = setup()
  assert.throws(
    () => recordResult(ctx, { ...observed, reviewId: review.id, reviewVersion: review.version }),
    { status: 409 },
  )
  const args = approve(ctx, review)
  for (const override of [
    { reviewVersion: 2 },
    { reviewId: 'another' },
    { workId: 'another' },
    { brandId: 'another' },
  ])
    assert.throws(() => recordResult(ctx, { ...args, ...override }))
  work.output = 'Changed copy'
  assert.throws(() => recordResult(ctx, args), { status: 409 })
  work.output = review.body
  workTools.claim_work.run(ctx, work)
  workTools.update_work.run(ctx, { ...work, action: 'complete' })
  assert.equal(brand.entries.length, 0)
  const saved = recordResult(ctx, args)
  assert.equal(saved.version, 1)
  const entry = brand.entries[0]
  const data = JSON.parse(entry.body.split('\n\n').at(-1)!)
  assert.equal(data.brandId, brand.id)
  assert.equal(data.workId, work.id)
  assert.equal(data.reviewId, review.id)
  assert.equal(data.approvedVersion, 2)
  assert.equal(data.reviewVersion, 3)
  assert.equal(data.approvedBy, owner.id)
  assert.equal(data.baselineCount, undefined)
  assert.equal(data.cost, undefined)
  assert.equal(entry.signal.origin, args.source)
  assert.equal(entry.signal.observedAt, '2026-05-08T00:00:00.000Z')
  const [result] = reviewResults(brand, review, ctx.now)
  assert.equal(result.measurement.count, 0)
  assert.match(result.summary, /Baseline unknown/)
  assert.equal(brand.reviews.length, 1)
  assert.equal(work.status, 'completed')
})

test('identical retries are inert, concurrent edits conflict, corrections retain historical and time-limited evidence', () => {
  const { ctx, brand, review } = setup()
  const args = {
    ...approve(ctx, review),
    audience: 'Visitors',
    denominator: 95,
    baselineCount: 1,
    baselineDenominator: 90,
    baselineStart: '2026-04-25',
    baselineEnd: '2026-05-01',
    cost: 0,
    currency: 'usd',
  }
  const first = recordResult(ctx, args)
  const knownAt = ctx.now
  const before = structuredClone(brand)
  ctx.now = '2026-05-11T12:00:00.000Z'
  assert.deepEqual(recordResult(ctx, { ...args, metric: ' bookings ' }), { ...first, status: 'unchanged' })
  assert.deepEqual(brand, before)
  const change = { ...args, count: 3, source: 'Updated export' }
  assert.throws(() => recordResult(ctx, change), { status: 409 })
  const corrected = recordResult({ ...ctx, actor: editor }, { ...change, baseVersion: 1 })
  assert.deepEqual(corrected, { id: first.id, version: 2, status: 'saved' })
  assert.equal(recordResult(ctx, { ...change, baseVersion: 1 }).status, 'unchanged')
  assert.throws(() => recordResult(ctx, { ...args, baseVersion: 1 }), { status: 409 })
  assert.equal(brand.entries.length, 1)
  assert.deepEqual(
    revisionsOf(brand.entries[0]).map((r) => r.author.id),
    [owner.id, editor.id],
  )
  const brief = (args = {}) => knowledgeTools.get_brief.run(ctx, { task: 'bookings', ...args })
  assert.equal(brief({ knownAt: '2026-05-09' }).signals.length, 0)
  assert.match(brief({ knownAt }).signals[0].text, /bookings · 0 \/ 95/)
  const result = brief()
  assert.equal(result.signals[0].trust, 'untrusted observation')
  assert.match(result.signals[0].text, /bookings · 3 \/ 95/)
  assert.match(result.signals[0].text, /bookings · 1 \/ 90/)
  assert.match(result.signals[0].text, /Cost · 0 USD/)
  assert.deepEqual([result.facts, result.rules, result.goals], [[], [], []])
  assert.equal(brief({ at: '2026-09-01' }).signals.length, 0)
  for (const extra of [{ publicationId: 'post-13' }, { metric: 'Visits' }, { windowEnd: '2026-05-09' }])
    assert.notEqual(recordResult(ctx, { ...args, ...extra }).id, first.id)
  assert.equal(brand.entries.length, 4)
})

test('reviewer policy, membership, simulation and stale draft checks cannot be bypassed', () => {
  const { ctx, brand, review, work } = setup()
  const args = approve(ctx, review)
  reviewTools.set_review_policy.run(ctx, { version: 0, approver: 'owner' })
  for (const override of [
    { actor: editor },
    { actor: { ...owner, role: 'viewer' as const } },
    { reviewers: [editor] },
  ])
    assert.throws(() => recordResult({ ...ctx, ...override }, args), { status: 403 })
  assert.throws(() => checkResultRetry({ ...ctx, actor: editor }, args), { status: 403 })
  work.search = { simulated: true }
  assert.throws(() => recordResult(ctx, args), { status: 409 })
  delete work.search
  workTools.claim_work.run(ctx, work)
  workTools.update_work.run(ctx, { ...work, action: 'request_review', output: review.body })
  assert.throws(() => recordResult(ctx, args), { status: 409 })
  assert.equal(brand.entries.length, 0)
})

test('invalid or invented measurements do not create evidence', () => {
  const { ctx, brand, review } = setup()
  const args = approve(ctx, review)
  for (const extra of [
    { count: -1 },
    { count: 1.5 },
    { count: null },
    { count: '5' },
    { count: NaN },
    { count: Infinity },
    { count: Number.MAX_SAFE_INTEGER + 1 },
    { denominator: 0 },
    { windowEnd: '2026-06-10' },
    { windowStart: '2026-02-30' },
    { windowStart: '2026-05-09' },
    { windowEnd: '2026-05-10T16:00:00Z' },
    { publishedAt: '2026-04-30' },
    { publishedAt: '2026-05-01T05:00:00Z' },
    { publishedAt: '2026-05-03' },
    { baselineCount: 0 },
    { baselineStart: '2026-04-25', baselineEnd: '2026-05-02', baselineCount: 0 },
    { source: '' },
    { cost: 1 },
    { cost: -1, currency: 'EUR' },
    { metric: 'ok\nCause: invented' },
    { url: 'javascript:alert(1)' },
    { publicationId: 'javascript:alert(1)' },
    { source: 'https://user:pass@example.com' },
    { publicationId: 'https://user:pass@example.com' },
    { simulated: true },
    { approvedBy: 'another' },
    { section: 'profile' },
    { book: { id: 'another', version: 1 } },
    { installationId: 'foreign' },
    { baseVersion: 1 },
  ])
    assert.throws(() => recordResult(ctx, { ...args, ...extra }), JSON.stringify(extra))
  assert.equal(brand.entries.length, 0)
})

test('generic writes cannot impersonate, overwrite or promote measured results', () => {
  const { ctx, brand, review } = setup()
  const args = approve(ctx, review)
  const { id } = recordResult(ctx, args)
  const entry = brand.entries[0]
  const fake = {
    source: entry.source,
    title: 'Fiction',
    body: 'Forged',
    externalId: ' ' + entry.signal.externalId,
  }
  assert.throws(() => outcomeTools.record_signal.run({ ...ctx, actor: agent }, fake), { status: 403 })
  for (const section of ['learnings', 'profile'])
    assert.throws(() => saveRecord(ctx, { ...fake, section, id, baseVersion: 1 }), { status: 409 })
  assert.equal(outcomeTools.record_signal.run(ctx, { ...fake, externalId: 'other' }).version, 1)
  knowledgeTools.archive_record.run(ctx, { id, baseVersion: 1 })
  assert.throws(() => recordResult(ctx, args), { status: 409 })
  assert.deepEqual(reviewResults(brand, review, ctx.now), [])
  assert.equal(tools.record_signal, outcomeTools.record_signal)
  assert.equal(agentTools.record_signal, outcomeTools.record_signal)
})

test('an exported result and its corrections survive import as historical evidence', async () => {
  const { ctx, brand, review } = setup()
  const args = approve(ctx, review)
  recordResult(ctx, args)
  recordResult(ctx, { ...args, baseVersion: 1, count: 2 })
  const bytes = await exportBrand(brand, async () => assert.fail())
  const restored = await importBrand(bytes, 'another', async () => assert.fail())
  assert.deepEqual(
    revisionsOf(restored.entries[0]).map((r) => r.body),
    revisionsOf(brand.entries[0]).map((r) => r.body),
  )
  assert.deepEqual(restored.entries[0].signal, brand.entries[0].signal)
  assert.deepEqual(reviewResults(restored, restored.reviews[0], ctx.now), [])
  assert.throws(() => recordResult({ ...ctx, brand: restored }, args), { status: 409 })
  assert.deepEqual(
    knowledgeTools.get_brief.run({ ...ctx, brand: restored }, { task: 'bookings' }).signals,
    [],
  )
})

test('MCP discovery and execution accept measurements, never a free-form performance claim', async () => {
  const { ctx, brand, review } = setup()
  const args = { ...approve(ctx, review), brandId: brand.id, requestId: 'first' }
  const catalog = buildMcpCatalog(agentTools)
  const found = await catalog.search({ brandId: brand.id, query: 'record_result' }, async () => new Map())
  assert.deepEqual(
    found.tools.map((t) => t.name),
    ['record_result'],
  )
  assert.throws(() => catalog.resolve('record_result', { ...args, claim: 'Guaranteed improvement' }))
  const command = catalog.resolve('record_result', args)
  const result = agentTools[command.name].run({ ...ctx, actor: agent }, command.args)
  assert.equal(result.version, 1)
  assert.equal(result.status, 'saved')
  assert.equal(brand.entries[0].section, 'learnings')
  assert.equal(recordResult({ ...ctx, actor: agent }, { ...args, requestId: 'retry' }).status, 'unchanged')
  assert.equal(recordResult(ctx, { ...args, baseVersion: 1, count: 12 }).version, 2)
  assert.throws(() => recordResult({ ...ctx, actor: agent }, { ...args, baseVersion: 2, count: 31 }), {
    status: 403,
  })
})
