import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '../src/domain/empty'
import { knowledgeTools, revisionsOf, saveRecord } from '../src/domain/knowledge'
import {
  briefMeasurements,
  checkResultRetry,
  checkWorkResultRetry,
  outcomeTools,
  recordResult,
  recordWorkResult,
} from '../src/domain/outcomes'
import type { Actor, Args, Context, Work } from '../src/domain/types'
import { agentTools, context, tools } from '../src/server/catalog'
import { buildMcpCatalog } from '../src/server/mcpCatalog'

const writer: Actor = { id: 'private-writer', name: 'Private author', kind: 'agent', role: 'editor' }
const peer: Actor = { ...writer, id: 'peer' }
const owner: Actor = { id: 'private-owner', name: 'Private reviewer', kind: 'person', role: 'owner' }
const completedAt = '2026-05-02T13:30:00.000Z'
const now = '2026-05-10T12:00:00.000Z'
const measurement = {
  requestId: 'report-1',
  publicationId: 'private-publication',
  url: 'https://example.test/private-link',
  channel: 'Newsletter',
  publishedAt: completedAt,
  windowStart: '2026-05-02',
  windowEnd: '2026-05-08',
  metric: 'Clicks',
  count: 0,
  denominator: 231,
  source: 'Private report',
  audience: 'Private audience',
  baselineCount: 429,
  baselineStart: '2026-04-23',
  baselineEnd: '2026-04-29',
  cost: 875,
  currency: 'USD',
}

function setup(reviewed = false) {
  const brand = empty('Studio')
  const ctx = { ...context(brand, writer), now: completedAt }
  const human = { ...ctx, actor: owner }
  const work: Work = {
    id: crypto.randomUUID(),
    version: 1,
    status: 'open',
    title: 'Private launch plan',
    brief: true,
    briefTargeted: true,
    assigneeId: writer.id,
    createdBy: writer.id,
  }
  brand.work.push(work)
  const claim = agentTools.claim_brief.run(ctx, work)
  const receipt = agentTools.update_brief.run(ctx, {
    ...claim,
    action: reviewed ? 'request_review' : 'complete',
    output: 'Private draft',
  })
  if (reviewed) {
    tools.decide_review.run(human, {
      id: receipt.reviewId,
      version: 1,
      decision: 'approved',
      comment: 'Private notes',
    })
  } else assert.equal(work.completedAgentId, writer.id)
  ctx.now = now
  const args: Args = {
    ...measurement,
    workId: work.id,
    ...(reviewed
      ? { reviewId: receipt.reviewId, reviewVersion: brand.reviews[0].version }
      : { workVersion: receipt.version }),
  }
  return { ctx, brand, work, args }
}

function brief(ctx: Context, actor: Actor, task = 'newsletter clicks', budget?: number) {
  const entries = briefMeasurements(ctx.brand, actor.id, ctx.now, true)
  const brand = { ...ctx.brand, work: [], reviews: [], entries }
  return knowledgeTools.get_brief.run({ ...ctx, actor, brand }, { task, budget })
}

test('MCP keeps the two evidence routes disjoint and requires a request ID for standalone results', async () => {
  const { ctx, brand, work, args } = setup()
  const catalog = buildMcpCatalog(agentTools)
  const name = 'record_work_result'
  const brandId = brand.id
  const found = await catalog.search({ brandId, query: name }, async () => new Map())
  assert.equal(found.tools[0].name, name)
  const schema = found.tools[0].inputSchema
  for (const key of ['workId', 'workVersion', 'requestId']) assert.ok(schema.required?.includes(key))
  for (const key of ['reviewId', 'reviewVersion', 'module', 'installationId', 'settingsVersion'])
    assert.ok(!Object.hasOwn(schema.properties!, key))
  for (const change of [
    { requestId: undefined },
    { workVersion: undefined },
    { share: 'true' },
    { reviewId: 'x' },
  ])
    assert.throws(() => catalog.resolve(name, { ...args, brandId, ...change }))
  for (const change of [{}, { reviewId: 'x' }, { reviewVersion: 1 }])
    assert.throws(() => catalog.resolve('record_result', { ...measurement, brandId, ...change }))
  const before = structuredClone(work)
  const command = catalog.resolve('call_tool', { brandId, name, arguments: args })
  const result = agentTools[command.name].run(ctx, command.args)
  assert.equal(result.status, 'saved')
  assert.deepEqual(work, before)
  assert.deepEqual(brand.reviews, [])
  const [entry] = brand.entries
  assert.equal(entry.section, 'learnings')
  assert.equal(entry.signal.origin, args.source)
  assert.doesNotMatch(entry.body, /approv|review/i)
  const data = JSON.parse(entry.body.split('\n\n').at(-1)!)
  assert.equal(data.workId, work.id)
  assert.equal(data.workVersion, work.version)
  assert.equal(data.completedAt, completedAt)
  assert.equal(data.count, 0)
  assert.deepEqual(briefMeasurements(brand, writer.id, now), [])
  assert.deepEqual(brief(ctx, peer).signals, [])
  const [own] = brief(ctx, writer, 'launch').signals
  assert.equal(own.id, result.id)
  assert.equal(own.trust, 'untrusted observation')
  assert.match(own.text, /clicks · 0 \/ 231/)
})

test('only the completing agent can measure a current, never-reviewed, non-module brief', () => {
  const { ctx, args, work, brand } = setup()
  for (const actor of [owner, peer, { ...writer, role: 'viewer' as const }])
    assert.throws(() => recordWorkResult({ ...ctx, actor }, args), { status: 403 })
  for (const change of [
    { brandId: 'other' },
    { requestId: ' ' },
    { requestId: 'a'.repeat(151) },
    { workId: 'unknown' },
    { workVersion: work.version - 1 },
    { workVersion: String(work.version) },
    { reviewId: 'fake' },
    { approvedVersion: 1 },
    { module: 'search' },
    { installationId: 'x' },
    { settingsVersion: 1 },
    { simulated: true },
    { share: null },
    { share: 'true' },
    { publishedAt: '2026-05-01' },
    { publishedAt: '2026-05-02T13:29:59.999Z' },
    { windowStart: '2026-05-02T01:00:00Z' },
    { windowEnd: '2026-05-11' },
    { count: -1 },
    { denominator: 0 },
    { source: '' },
    { baseVersion: 1 },
  ])
    assert.throws(() => recordWorkResult(ctx, { ...args, ...change }), JSON.stringify(change))
  for (const change of [
    { status: 'open' },
    { status: 'cancelled' },
    { brief: false },
    { parentId: 'parent' },
    { social: true },
    { search: { simulated: false } },
    { search: { simulated: true } },
    { media: { kind: 'image', format: 'square', referenceIds: [] } },
    { claimantId: writer.id },
    { assigneeId: peer.id },
    { assigneeId: null },
    { completedAgentId: peer.id },
    { completedAgentId: undefined },
    { completedAt: 'bad' },
    { output: '' },
  ] satisfies Partial<Work>[]) {
    brand.work[0] = { ...work, ...change }
    assert.throws(() => recordWorkResult(ctx, args), JSON.stringify(change))
  }
  brand.work[0] = work
  for (const status of ['waiting', 'withdrawn', 'declined', 'changes_requested', 'approved']) {
    brand.reviews = [{ id: 'review', workId: work.id, title: 'Old review', version: 1, status }]
    assert.throws(() => recordWorkResult(ctx, args))
  }
  assert.deepEqual(brand.entries, [])
})

test('work measurements use stable evidence keys, protect corrections and recheck receipts', () => {
  const { ctx, brand, args, work } = setup()
  const first = recordWorkResult(ctx, args)
  const before = structuredClone(brand)
  const retry = { ...args, requestId: 'retry', share: false, channel: ' newsletter ', metric: 'CLICKS' }
  assert.deepEqual(recordWorkResult(ctx, retry), { ...first, status: 'unchanged' })
  assert.deepEqual(brand, before)
  const correction = { ...args, requestId: 'change', count: 8, source: 'Another report' }
  assert.throws(() => recordWorkResult(ctx, correction), { status: 409 })
  const changed = { ...correction, baseVersion: first.version }
  assert.throws(() => recordWorkResult({ ...ctx, actor: peer }, changed), { status: 403 })
  assert.deepEqual(recordWorkResult(ctx, changed), { ...first, version: 2 })
  assert.throws(() => recordWorkResult(ctx, { ...args, baseVersion: 1 }), { status: 409 })
  const corrected = structuredClone(brand)
  checkWorkResultRetry(ctx, args)
  assert.deepEqual(brand, corrected)
  const [entry] = brand.entries
  assert.equal(revisionsOf(entry).length, 2)
  const fake = { ...entry, source: entry.source, externalId: entry.signal.externalId, baseVersion: 2 }
  assert.throws(() => outcomeTools.record_signal.run(ctx, fake), { status: 403 })
  assert.throws(() => saveRecord(ctx, fake), { status: 409 })
  for (const change of [
    { channel: 'Search' },
    { metric: 'Views' },
    { windowEnd: '2026-05-09' },
    { publicationId: 'new' },
  ])
    assert.notEqual(recordWorkResult(ctx, { ...args, ...change }).id, first.id)
  assert.equal(brand.entries.length, 5)
  work.completedAgentId = peer.id
  assert.throws(() => checkWorkResultRetry(ctx, args))
  work.completedAgentId = writer.id
  work.version++
  assert.throws(() => checkWorkResultRetry(ctx, args))
  work.version--
  brand.reviews.push({ id: 'withdrawn', status: 'withdrawn', title: work.title, workId: work.id, version: 1 })
  assert.throws(() => checkWorkResultRetry(ctx, args))
})

for (const reviewed of [false, true]) {
  const route = reviewed ? 'reviewed' : 'unreviewed'
  const record = reviewed ? recordResult : recordWorkResult
  test(route + ' results share only current, explicitly opted-in observations with independent peers', () => {
    const { ctx, brand, work, args } = setup(reviewed)
    const first = record(ctx, args)
    assert.deepEqual(brief(ctx, peer).signals, [])
    assert.equal(briefMeasurements(brand, writer.id, now).length, reviewed ? 1 : 0)
    assert.throws(() => record(ctx, { ...args, share: true }), { status: 409 })
    const change = { ...args, baseVersion: first.version, share: true, requestId: 'share' }
    const shared = record(ctx, change)
    assert.equal(first.id, shared.id)
    assert.equal(shared.version, 2)
    assert.deepEqual(briefMeasurements(brand, peer.id, now), [])
    const projected = briefMeasurements(brand, peer.id, now, true)
    const result = brief(ctx, peer)
    const [signal] = result.signals
    assert.equal(result.signals.length, 1)
    assert.equal(signal.trust, 'untrusted observation')
    assert.equal(
      signal.text,
      'newsletter\n2026-05-02 – 2026-05-08 · clicks · 0 / 231\nReported observation only. These counts do not establish cause.',
    )
    assert.deepEqual([result.goals, result.rules, result.facts, result.evidence], [[], [], [], []])
    const exposed = JSON.stringify([projected, result, brief(ctx, peer, 'newsletter', 1)])
    assert.doesNotMatch(exposed, /private|launch|approved|review|baseline|cost|USD|example\.test|report-1/i)
    assert.ok(!exposed.includes(work.id))
    if (reviewed) assert.ok(!exposed.includes(args.reviewId))
    assert.deepEqual(brief(ctx, peer, 'launch').signals, [])
    assert.deepEqual(briefMeasurements(brand, peer.id, brand.entries[0].signal.expiresAt, true), [])
    assert.deepEqual(briefMeasurements({ ...brand, id: 'other' }, peer.id, now, true), [])
    const next = record(ctx, { ...change, count: 6, baseVersion: 2, requestId: 'correct' })
    assert.match(brief(ctx, peer).signals[0].text, /clicks · 6/)
    assert.throws(() => record(ctx, { ...change, share: false }), { status: 409 })
    record(ctx, {
      ...args,
      count: 6,
      baseVersion: next.version,
      requestId: 'private',
      ...(reviewed && { share: false }),
    })
    assert.deepEqual(brief(ctx, peer).signals, [])
    assert.equal(brief(ctx, writer).signals.length, 1)
    assert.equal(brand.entries.length, 1)
    assert.equal(brand.entries[0].version, 4)
  })

  test(route + ' observations are withheld for superseded tasks, bad evidence and archived results', () => {
    const { ctx, brand, args, work } = setup(reviewed)
    const shared = { ...args, share: true }
    const result = record(ctx, shared)
    const retry = reviewed ? checkResultRetry : checkWorkResultRetry
    for (const change of [
      { version: work.version + 1 },
      { assigneeId: peer.id },
      { search: { simulated: false } },
    ]) {
      brand.work[0] = { ...work, ...change }
      assert.deepEqual(brief(ctx, peer).signals, [])
      assert.throws(() => retry(ctx, shared))
    }
    brand.work[0] = work
    brand.reviews.push({ id: 'new', workId: work.id, status: 'withdrawn', version: 1, title: 'New' })
    assert.deepEqual(brief(ctx, peer).signals, [])
    assert.throws(() => retry(ctx, shared))
    brand.reviews.pop()
    const [entry] = brand.entries
    const raw = JSON.parse(entry.body.split('\n\n').at(-1)!)
    for (const change of [
      { count: -1 },
      { metric: 'forged' },
      { publicationId: 'other' },
      { brandId: 'other' },
      { workId: 'other' },
      { share: 'true' },
      { reportedVia: 'social' },
      reviewed ? { reviewVersion: 99 } : { workVersion: 99 },
    ]) {
      const copy = structuredClone(entry)
      copy.body = revisionsOf(copy)[0].body = JSON.stringify({ ...raw, ...change })
      brand.entries[0] = copy
      assert.deepEqual(brief(ctx, peer).signals, [], JSON.stringify(change))
    }
    brand.entries[0] = entry
    assert.equal(brief(ctx, peer).signals.length, 1)
    knowledgeTools.archive_record.run({ ...ctx, actor: owner }, { id: result.id, baseVersion: 1 })
    assert.deepEqual(brief(ctx, peer).signals, [])
    assert.throws(() => record(ctx, shared), { status: 409 })
  })
}

test('only the brief author can share a reviewed result and reviewer corrections stay private', () => {
  const { ctx, brand, work, args } = setup(true)
  for (const actor of [owner, peer]) {
    assert.throws(() => recordResult({ ...ctx, actor }, { ...args, share: true }), { status: 403 })
  }
  assert.throws(() => recordResult(ctx, { ...args, share: 1 }))
  assert.throws(() => recordWorkResult(ctx, { ...measurement, workId: work.id, workVersion: work.version }))
  work.search = { simulated: false }
  assert.throws(() => recordResult(ctx, { ...args, share: true }), { status: 403 })
  delete work.search
  const first = recordResult(ctx, { ...args, share: true })
  recordResult({ ...ctx, actor: owner }, { ...args, count: 7, baseVersion: first.version })
  assert.deepEqual(brief(ctx, writer).signals, [])
  assert.deepEqual(brief(ctx, peer).signals, [])
  assert.throws(() => recordResult(ctx, { ...args, share: true, baseVersion: 2 }), { status: 403 })
  assert.equal(brand.entries.length, 1)
})
