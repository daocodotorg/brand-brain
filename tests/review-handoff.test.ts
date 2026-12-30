import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '../src/domain/empty'
import type { Actor, Args, Work } from '../src/domain/types'
import { agentTools, context, tools } from '../src/server/catalog'

const owner: Actor = { id: 'owner', name: 'Private reviewer', kind: 'person', role: 'owner' }
const editor: Actor = { ...owner, id: 'editor', role: 'editor' }
const writer: Actor = { id: 'writer', name: 'Agent', kind: 'agent', role: 'editor' }
const peer: Actor = { ...writer, id: 'peer' }
const list = 'list_my_reviews'
const read = 'get_review_handoff'
const ref = ({ id, version }: Args) => ({ id, version })

function setup() {
  const brand = empty('Studio')
  brand.agents = [writer, peer]
  function run(actor: Actor, name: string, args: Args = {}) {
    const catalog = actor.kind === 'agent' ? agentTools : tools
    const ctx = context(brand, actor, [owner, editor])
    ctx.publicOrigin = 'https://studio.example.test'
    return structuredClone(catalog[name].run(ctx, { brandId: brand.id, ...args }))
  }
  return { brand, run }
}

test('scoped handoffs keep broad Postgres reads intact and expose only current votes for the draft', () => {
  const { run, brand } = setup()
  run(owner, 'set_review_policy', { version: 0, approvals: 'all' })
  const request = run(writer, 'request_review', { title: 'Update', body: 'Early text' })
  const { id } = request
  assert.deepEqual(run(peer, list).reviews, [])
  assert.throws(() => run(peer, read, { id }), { status: 403 })
  assert.throws(() => run(owner, list), { status: 403 })
  assert.throws(() => run({ ...writer, role: 'viewer' }, list), { status: 403 })
  assert.throws(() => run(writer, list, { brandId: 'other' }), { status: 403 })
  assert.equal(run(peer, 'get_review', { id }).body, 'Early text')
  assert.equal(run(peer, 'list_reviews')[0].id, id)
  run(editor, 'decide_review', { ...ref(request), decision: 'approved', comment: 'Private note' })
  const partial = run(writer, read, { id })
  assert.deepEqual(partial.approval, { approved: 1, required: 2 })
  assert.doesNotMatch(JSON.stringify(partial), /Private|voters|decisions|submittedBy/)
  const edited = run(owner, 'edit_review', { ...ref(request), body: 'Revised text' })
  assert.deepEqual(run(writer, read, { id }).approval, { approved: 0, required: 2 })
  const decision = run(owner, 'decide_review', {
    ...ref(edited),
    decision: 'changes_requested',
    comment: 'Shorten it.',
  })
  const changes = run(writer, read, { id })
  assert.equal(changes.feedback, 'Shorten it.')
  assert.equal(changes.body, edited.body)
  assert.equal(changes.version, decision.version)
  assert.match(changes.nextAction, /request_review/)
  run(owner, 'request_review', { ...ref(decision), title: request.title, body: 'Human replacement' })
  assert.deepEqual(run(writer, list).reviews, [])
  assert.throws(() => run(writer, read, { id }), { status: 403 })
  assert.equal(brand.reviews.length, 1)
})

test('knowledge handoffs distinguish the proposal from its explanation and respect owner locks', () => {
  const { run } = setup()
  const record = { section: 'profile', title: 'Price', body: 'Old price' }
  const entry = run(owner, 'save_record', record)
  run(owner, 'set_record_lock', { id: entry.id, baseVersion: entry.version, locked: true })
  const proposal = {
    title: 'Update price',
    body: 'The offer changed.',
    record: { ...record, id: entry.id, baseVersion: entry.version, body: 'Proposed price' },
  }
  const { id } = run(writer, 'request_review', proposal)
  run(owner, 'edit_review', { id, version: 1, body: 'Edited price' })
  const handoff = run(writer, read, { id })
  assert.equal(handoff.turn, 'owner')
  assert.match(handoff.reason, /locked/i)
  assert.equal(handoff.body, proposal.body)
  assert.equal(handoff.record.body, 'Edited price')
  assert.doesNotMatch(JSON.stringify(handoff), /Old price|Proposed price|Private reviewer|previous/)
  run(owner, 'decide_review', { id, version: 2, decision: 'changes_requested', comment: 'Add currency.' })
  const feedback = run(writer, read, { id })
  assert.match(feedback.nextAction, /same record/)
  run(writer, 'request_review', {
    ...ref(feedback),
    ...proposal,
    record: { ...feedback.record, body: 'USD 20' },
  })
  assert.equal(run(writer, read, { id }).record.body, 'USD 20')
})

test('current Work, targeting, claim and final vote all fence a handoff', () => {
  const { run, brand } = setup()
  const job = run(owner, 'queue_brief', { prompt: 'Write a headline.' })
  const [task] = brand.work
  task.agentReview = 'require'
  task.reviewReason = 'Check the offer with sales.'
  const held = run(writer, 'claim_brief', ref(job))
  const { reviewId: id } = run(writer, 'update_brief', { ...held, action: 'request_review', output: 'Title' })
  const [draft] = brand.reviews
  const handoff = () => run(writer, read, { id })
  const hidden = () => {
    assert.deepEqual(run(writer, list).reviews, [])
    assert.throws(handoff, { status: 403 })
  }
  assert.equal(handoff().reviewReason, task.reviewReason)
  assert.match(handoff().reason, /required sign-off/)
  for (const change of [
    { claimantId: peer.id },
    { assigneeId: peer.id },
    { briefTargeted: true },
    { parentId: 'parent' },
    { output: 'Stale' },
    { version: task.version + 1 },
    { brief: false },
    { social: true },
  ] satisfies Partial<Work>[]) {
    brand.work[0] = { ...task, ...change }
    hidden()
  }
  brand.work[0] = task
  run(owner, 'decide_review', { ...ref(draft), decision: 'approved' })
  assert.equal(handoff().status, 'approved')
  const decision = draft.decisions.at(-1)
  for (const change of [{ partial: true }, { actor: writer }, { version: draft.version }]) {
    brand.reviews[0] = { ...draft, decisions: [{ ...decision, ...change }] }
    hidden()
  }
  brand.reviews[0] = draft
  brand.work[0] = { ...task, version: task.version + 1 }
  hidden()
  brand.work[0] = task
  brand.reviews.push({ ...draft, id: 'later', briefAgentId: peer.id })
  hidden()
})

test('page boundaries, filters and URLs are bound to visible reviews only', () => {
  const { run, brand } = setup()
  brand.id = 'one/brand'
  for (let i = 0; i < 21; i++) {
    run(writer, 'request_review', { title: 'Draft ' + i, body: 'Current draft' })
  }
  const other = run(peer, 'request_review', { title: 'Hidden', body: 'Unrelated' })
  const first = run(writer, list, { status: 'pending' })
  assert.equal(first.reviews.length, 20)
  assert.ok(first.nextCursor)
  assert.throws(() => run(writer, list, { cursor: other.id }), /cursor/)
  const last = run(writer, list, { status: 'waiting', cursor: first.nextCursor })
  assert.equal(last.nextCursor, undefined)
  assert.equal(last.reviews.length, 1)
  assert.equal(new Set([...first.reviews, ...last.reviews].map((r) => r.id)).size, 21)
  assert.doesNotMatch(JSON.stringify(first), /Current draft|Hidden/)
  brand.reviews[0].id = 'review?#/'
  assert.equal(
    run(writer, read, { id: 'review?#/' }).reviewUrl,
    'https://studio.example.test/#/one%2Fbrand/reviews/review%3F%23%2F',
  )
})
