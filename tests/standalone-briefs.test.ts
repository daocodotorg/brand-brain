import assert from 'node:assert/strict'
import test from 'node:test'
import { checkBriefRetry, completedBrief } from '../src/domain/briefs'
import { empty } from '../src/domain/empty'
import type { Actor, Args, Work } from '../src/domain/types'
import { releaseAgent } from '../src/domain/work'
import { agentTools, context, tools } from '../src/server/catalog'

const owner: Actor = { id: 'owner', name: 'Private reviewer', kind: 'person', role: 'owner' }
const writer: Actor = { id: 'writer', name: 'Writer', kind: 'agent', role: 'editor' }
const peer: Actor = { ...writer, id: 'peer' }
const title = 'Launch email'
const output = 'Doors open Friday.'

function setup() {
  const brand = empty('Studio')
  const ctx = context(brand, writer)
  function run(actor: Actor, name: string, args: Args = {}) {
    const catalog = actor.kind === 'agent' ? agentTools : tools
    const result = catalog[name].run({ ...context(brand, actor), now: ctx.now }, args)
    if (name === 'list_my_briefs' || name === 'start_brief')
      assert.deepEqual(result, JSON.parse(JSON.stringify(result)))
    return structuredClone(result)
  }
  const start = (actor = writer, objective = title) =>
    run(actor, 'start_brief', {
      title: objective,
      description: 'Private context',
      requestId: crypto.randomUUID(),
    })
  const mine = (actor = writer, args: Args = {}) => run(actor, 'list_my_briefs', args)
  return { brand, ctx, run, start, mine }
}

test('start creates one private, immediately usable claim and complete needs no modules or review', () => {
  const { brand, ctx, run, start, mine } = setup()
  const claim = start()
  const { id } = claim
  assert.deepEqual(claim, {
    id,
    status: 'claimed',
    version: 2,
    generation: 1,
    expiresAt: new Date(Date.parse(ctx.now) + 30 * 60_000).toISOString(),
  })
  assert.equal(brand.work.length, 1)
  const [work] = brand.work
  assert.ok(work.brief && work.briefTargeted && !work.agentQueue && !work.parentId)
  assert.equal(work.createdBy, writer.id)
  assert.equal(work.assigneeId, writer.id)
  assert.equal(work.claimantId, writer.id)
  assert.equal(work.description, 'Private context')
  assert.deepEqual(
    brand.events.map((e) => e.action),
    ['work.claimed', 'work.created'],
  )
  assert.deepEqual(mine(), { briefs: [{ ...claim, title }] })
  assert.deepEqual(mine(peer, { id }), { briefs: [] })
  assert.deepEqual(run(peer, 'list_briefs'), [])
  assert.throws(() => run(peer, 'update_brief', { ...claim, action: 'complete', output }), { status: 409 })
  const done = run(writer, 'update_brief', { ...claim, action: 'complete', output })
  assert.equal(done.status, 'completed')
  assert.equal(work.completedAgentId, writer.id)
  assert.equal(work.completedAt, ctx.now)
  assert.deepEqual(brand.reviews, [])
  assert.deepEqual(run(writer, 'list_briefs'), [])
  assert.equal(completedBrief(brand, writer.id, id, done.version), work)
  assert.throws(() => completedBrief(brand, writer.id, id, claim.version), { status: 409 })

  const summary = { id, title, version: done.version, status: 'completed', completedAt: ctx.now }
  assert.deepEqual(mine(), { briefs: [summary] })
  const restart = context(JSON.parse(JSON.stringify(brand)), { ...writer, name: 'Renamed' })
  assert.deepEqual(agentTools.list_my_briefs.run(restart, { id }), { briefs: [{ ...summary, output }] })
  assert.deepEqual(mine(peer, { id }), { briefs: [] })
  assert.throws(() => completedBrief(brand, peer.id, id, done.version), { status: 403 })
})

test('agent-only start accepts no routing options or supplied identity, even outside MCP', () => {
  const { brand, run, start, mine } = setup()
  for (const actor of [owner, { ...writer, role: 'viewer' as const }]) {
    assert.throws(() => start(actor), { status: 403 })
    assert.throws(() => mine(actor), { status: 403 })
  }
  for (const extra of [
    { requestId: undefined },
    { requestId: ' ' },
    { requestId: 'x'.repeat(151) },
    { title: '' },
    { title: 'a'.repeat(201) },
    { description: false },
    { description: 'x'.repeat(10001) },
    { assigneeId: peer.id },
    { parentId: 'parent' },
    { dependsOn: [] },
    { queueAgent: true },
    { completedAgentId: peer.id },
    { social: true },
    { media: {} },
    { search: {} },
  ])
    assert.throws(() => run(writer, 'start_brief', { title, requestId: 'start', ...extra }), { status: 400 })
  brand.agents = [{ ...writer, briefs: false }]
  assert.throws(() => start(), { status: 403 })
  assert.throws(() => mine(), { status: 403 })
  assert.deepEqual(brand.work, [])
  assert.deepEqual(brand.events, [])
  assert.equal(agentTools.queue_brief, undefined)
})

test('expired and released claims remain private and a reassignment fences the original agent', () => {
  const { brand, ctx, run, start, mine } = setup()
  const first = start()
  const id = first.id
  const retry = () => checkBriefRetry(ctx, id, 'start_brief')
  retry()
  ctx.now = first.expiresAt
  const [expired] = mine().briefs
  assert.deepEqual(expired, { id, title, version: first.version, status: 'open' })
  assert.throws(() => run(writer, 'update_brief', { ...first, action: 'renew' }), { status: 409 })
  assert.throws(() => run(peer, 'claim_brief', expired), { status: 409 })
  const next = run(writer, 'claim_brief', expired)
  assert.ok(next.generation > first.generation)
  const released = run(writer, 'update_brief', { ...next, action: 'release' })
  assert.deepEqual(mine(peer), { briefs: [] })
  assert.equal(mine().briefs[0].version, released.version)
  brand.agents = [writer, peer]
  const moved = run(owner, 'manage_work', { ...released, action: 'reassign', assigneeId: peer.id })
  assert.throws(retry, { status: 403 })
  assert.deepEqual(mine(writer, { id }), { briefs: [] })
  const claim = run(peer, 'claim_brief', moved)
  releaseAgent(brand, peer.id, ctx.now)
  assert.deepEqual(mine(peer), { briefs: [] })
  assert.throws(() => run(peer, 'update_brief', { ...claim, action: 'complete', output }), { status: 409 })
})

test('only current, ordinary, attributable direct completions can be recovered or used for outcomes', () => {
  const { brand, run, mine } = setup()
  const job = run(owner, 'queue_brief', { prompt: title })
  assert.deepEqual(mine(), { briefs: [] })
  const claim = run(writer, 'claim_brief', job)
  assert.equal(mine().briefs[0].generation, claim.generation)
  const { id, version } = run(writer, 'update_brief', { ...claim, action: 'complete', output })
  const [work] = brand.work
  const read = () => completedBrief(brand, writer.id, id, version)
  assert.equal(read(), work)
  assert.equal(mine(writer, { id }).briefs[0].output, output)
  assert.deepEqual(mine(peer), { briefs: [] })
  for (const change of [
    { completedAgentId: undefined },
    { completedAgentId: peer.id },
    { completedAt: 'unknown' },
    { output: '' },
    { status: 'cancelled' },
    { claimantId: writer.id },
    { assigneeId: peer.id },
    { briefTargeted: true },
    { brief: false },
    { agentQueue: true },
    { parentId: 'parent' },
    { social: true },
    { search: { simulated: false } },
    { media: { kind: 'image', format: 'square', referenceIds: [] } },
  ] satisfies Partial<Work>[]) {
    brand.work[0] = { ...work, ...change }
    assert.throws(read, JSON.stringify(change))
    assert.deepEqual(mine(writer, { id }), { briefs: [] }, JSON.stringify(change))
  }
  brand.work[0] = work
  brand.reviews.push({
    id: 'old',
    version: 1,
    workId: id,
    title,
    status: 'withdrawn',
    briefAgentId: writer.id,
  })
  assert.throws(read, { status: 409 })
  assert.deepEqual(mine(writer, { id }), { briefs: [] })
})

test('generic completion cannot convert an inherited checkpoint into the new claimant’s output', () => {
  const { run, mine, brand } = setup()
  const job = run(owner, 'queue_brief', { prompt: title })
  const first = run(writer, 'claim_brief', job)
  const saved = run(writer, 'update_work', { ...first, action: 'release', output })
  const next = run(peer, 'claim_brief', saved)
  const done = run(peer, 'update_work', { ...next, action: 'complete' })
  assert.equal(done.completedAgentId, undefined)
  assert.throws(() => completedBrief(brand, peer.id, job.id, done.version))
  assert.deepEqual(mine(peer), { briefs: [] })
})

test('optional review follows the submitting agent across edits and returns only the current signed copy', () => {
  const { brand, run, start, mine } = setup()
  const claim = start()
  const { id, reviewId } = run(writer, 'update_brief', { ...claim, action: 'request_review', output })
  run(owner, 'comment_review', { id: reviewId, version: 1, body: 'Private comment' })
  const body = 'Doors open Saturday.'
  const edit = run(owner, 'edit_review', { id: reviewId, version: 1, body })
  assert.equal(edit.submittedBy.id, owner.id)
  const waiting = {
    id,
    title,
    status: 'open',
    version: edit.workVersion,
    reviewId,
    reviewStatus: 'waiting',
    reviewVersion: edit.version,
  }
  assert.deepEqual(mine(), { briefs: [waiting] })
  assert.deepEqual(mine(writer, { id }), { briefs: [waiting] })
  assert.deepEqual(mine(writer, { query: 'Saturday' }), { briefs: [] })
  assert.deepEqual(mine(peer), { briefs: [] })
  assert.throws(() => run(writer, 'claim_brief', waiting), { status: 409 })
  const approval = run(owner, 'decide_review', {
    id: reviewId,
    version: edit.version,
    decision: 'approved',
    comment: 'Private note',
  })
  const [work] = brand.work
  const approved = {
    ...waiting,
    status: 'completed',
    version: work.version,
    reviewStatus: 'approved',
    reviewVersion: approval.version,
    approvedAt: approval.decisions.at(-1).at,
  }
  const restart = context(JSON.parse(JSON.stringify(brand)), writer)
  assert.deepEqual(agentTools.list_my_briefs.run(restart, {}), { briefs: [approved] })
  assert.deepEqual(mine(writer, { id }), { briefs: [{ ...approved, output: body }] })
  assert.deepEqual(mine(peer, { id }), { briefs: [] })
  assert.throws(() => completedBrief(brand, writer.id, id, work.version))
  for (const change of [{ output }, { version: work.version + 1 }, { assigneeId: peer.id }]) {
    brand.work[0] = { ...work, ...change }
    assert.deepEqual(mine(writer, { id }), { briefs: [] })
  }
  brand.work[0] = work
  brand.reviews[0].decisions.at(-1).partial = true
  assert.deepEqual(mine(writer, { id }), { briefs: [] })
})

test('only the last submitting agent can discover a returned shared brief after resubmission', () => {
  const { run, mine } = setup()
  const job = run(owner, 'queue_brief', { prompt: title })
  const submit = (actor: Actor, text: string) => {
    const [row] = run(actor, 'list_briefs')
    const claim = run(actor, 'claim_brief', row)
    assert.deepEqual(mine(actor), { briefs: [{ ...claim, title }] })
    return run(actor, 'update_brief', { ...claim, action: 'request_review', output: text })
  }
  const { reviewId } = submit(writer, output)
  run(owner, 'decide_review', {
    id: reviewId,
    version: 1,
    decision: 'changes_requested',
    comment: 'Change the date',
  })
  assert.equal(mine().briefs[0].reviewStatus, 'changes_requested')
  assert.deepEqual(mine(peer), { briefs: [] })
  const next = submit(peer, 'Revised date')
  assert.equal(next.reviewId, reviewId)
  assert.deepEqual(mine(writer, { id: job.id }), { briefs: [] })
  assert.equal(mine(peer).briefs[0].reviewId, reviewId)
})

test('title search caps visible results and uses a still-authorized cursor across new starts', () => {
  const { start, mine, brand } = setup()
  const jobs = Array.from({ length: 27 }, (_, i) => start(writer, 'Email ' + i))
  const other = start(peer)
  start(writer, 'Another objective')
  const query = 'EMAIL'
  const page = mine(writer, { query })
  assert.deepEqual(
    page.briefs.map((b: Work) => b.id),
    jobs
      .slice(2)
      .reverse()
      .map((b) => b.id),
  )
  const cursor = page.nextCursor
  assert.ok(cursor)
  start()
  const last = mine(writer, { query, cursor })
  assert.deepEqual(
    last.briefs.map((b: Work) => b.id),
    [jobs[1].id, jobs[0].id],
  )
  assert.equal(last.nextCursor, undefined)
  assert.equal(mine(writer, { id: jobs[0].id }).briefs.length, 1)
  assert.deepEqual(mine(writer, { query: 'Private context' }), { briefs: [] })
  assert.throws(() => mine(writer, { cursor: other.id }), { status: 400 })
  assert.throws(() => mine(peer, { cursor }), { status: 400 })
  brand.work.find((w) => w.id === cursor)!.assigneeId = peer.id
  assert.throws(() => mine(writer, { query, cursor }), { status: 400 })
})
