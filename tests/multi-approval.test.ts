import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { getReviewPolicy, resetEditorApprovals } from '../src/domain/reviews'
import type { Actor, ApprovalProgress, Args, Review } from '../src/domain/types'
import { exportBrand, importBrand } from '../src/server/archive'
import { empty } from '../src/server/db'
import { agentTools, context, tools } from '../src/server/tools'

const owner: Actor = { id: 'owner', name: 'Owner', kind: 'person', role: 'owner' }
const first: Actor = { id: 'a', name: 'Alex', kind: 'person', role: 'editor' }
const second: Actor = { ...first, id: 'b' }
const viewer: Actor = { ...first, id: 'viewer', role: 'viewer' }
const writer: Actor = { ...first, id: 'writer', kind: 'agent' }
const draft = { title: 'Launch', body: 'Preview text' }
const record = { title: 'Price', body: '$20', section: 'profile' }
const ref = ({ id, version }: Review) => ({ id, version })

function setup() {
  const brand = empty('Studio')
  const team = [owner, first, second]
  const run = (actor: Actor, name: string, args: Args) =>
    structuredClone(tools[name].run(context(brand, actor, team), args))
  const policy = (args: Args) =>
    run(owner, 'set_review_policy', { version: getReviewPolicy(brand).version, ...args })
  const progress = ({ id }: Review, who = owner): ApprovalProgress =>
    run(who, 'get_review', { id }).approvalProgress
  const approve = (who: Actor, review: Review, args: Args = {}) =>
    run(who, 'decide_review', { ...ref(review), decision: 'approved', ...args })
  return { brand, team, run, policy, progress, approve }
}

test('two people can approve the same proposal version and only the final vote saves it', () => {
  const { brand, run, policy, approve, progress } = setup()
  policy({ default: 'activity', profile: 'ask', approvals: 2 })
  const review = run(writer, 'request_review', { ...draft, record })
  const result = approve(first, review, { comment: 'Checked the price.' })
  assert.equal(result.status, 'waiting')
  assert.equal(result.version, review.version)
  assert.equal(result.resultId, undefined)
  assert.equal(brand.entries.length, 0)
  assert.equal(brand.events[0].action, 'review.vote')
  assert.equal(brand.reviews[0].approvalProgress, undefined)
  assert.deepEqual(result.approvalProgress, {
    required: 2,
    eligible: 3,
    approved: 1,
    voters: [{ id: first.id, name: first.name }],
    canApprove: false,
    round: 0,
    policyVersion: 1,
  })
  assert.equal(progress(review, second).canApprove, true)
  assert.equal(progress(review, viewer).canApprove, false)
  assert.equal(progress(review, writer).canApprove, false)
  const before = structuredClone(brand)
  assert.throws(() => approve({ ...first, name: 'Renamed' }, review), { status: 409 })
  for (const actor of [writer, viewer, { ...writer, id: first.id }])
    assert.throws(() => approve(actor, review), { status: 403 })
  assert.deepEqual(brand, before)
  const done = approve(second, review, { policyVersion: 1, approvalRound: 0 })
  assert.equal(done.status, 'approved')
  assert.equal(done.decisions[0].comment, 'Checked the price.')
  assert.equal(done.decisions[1].required, 2)
  assert.equal(brand.entries.length, 1)
  assert.equal(brand.entries[0].revisions[0].author.id, second.id)
  assert.throws(() => approve(owner, review), { status: 409 })
  assert.equal(brand.entries.length, 1)
})

test('approval rules validate real people, count each once and default older settings to one', () => {
  const { brand, run, team, policy, approve, progress } = setup()
  brand.settings.reviewPolicy = { default: 'ask', sections: {}, approver: 'editor', version: 1, history: [] }
  assert.equal(approve(first, run(writer, 'request_review', draft)).status, 'approved')
  team.push(writer, viewer, first)
  for (const approvals of [0, 1, -2, 1.5, 4, true, '2', 'any', null, {}, []])
    assert.throws(() => policy({ approvals }), { status: 400 })
  assert.throws(() => policy({ approvals: 2, approver: 'owner' }), { status: 400 })
  for (const actor of [first, viewer, { ...writer, role: 'owner' as const }])
    assert.throws(() => run(actor, 'set_review_policy', { version: 1, approvals: 2 }), { status: 403 })
  assert.equal(agentTools.decide_review, undefined)
  assert.equal(agentTools.set_review_policy, undefined)
  policy({ approvals: 'all', default: 'notify' })
  assert.equal(run(writer, 'request_review', { ...draft, record }).status, 'applied')
  const review = run(writer, 'request_review', draft)
  assert.equal(progress(review).required, 3)
  assert.equal(approve(first, review).status, 'waiting')
  assert.equal(approve(second, review).status, 'waiting')
  assert.throws(
    () => tools.decide_review.run(context(brand, owner), { ...ref(review), decision: 'approved' }),
    { status: 409 },
  )
  assert.equal(approve(owner, review).status, 'approved')
  assert.equal(brand.entries.length, 1)
  policy({ approver: 'owner' })
  const sole = run(writer, 'request_review', draft)
  assert.equal(progress(sole).required, 1)
  assert.throws(() => approve(first, sole), { status: 403 })
  assert.equal(approve(owner, sole).status, 'approved')
})

test('policy changes, edits and resubmissions require fresh votes and preserve earlier feedback', () => {
  const { brand, run, policy, approve, progress } = setup()
  policy({ approvals: 2 })
  const review = run(writer, 'request_review', draft)
  approve(first, review)
  policy({ library: 'blocked' })
  assert.equal(getReviewPolicy(brand).history.at(-1)?.approvals, 2)
  assert.equal(progress(review).approved, 0)
  assert.throws(() => approve(second, review, { policyVersion: 1 }), { status: 409 })
  assert.equal(approve(second, review).status, 'waiting')
  const edited = run(first, 'edit_review', { ...ref(review), body: 'New wording' })
  assert.equal(progress(edited).approved, 0)
  assert.throws(() => approve(owner, review), { status: 409 })
  approve(first, edited)
  const changes = run(first, 'decide_review', {
    ...ref(edited),
    decision: 'changes_requested',
    comment: 'Add a date.',
  })
  assert.throws(() => approve(second, changes), { status: 409 })
  const revised = run(writer, 'request_review', { ...ref(changes), ...draft, body: 'Next Friday' })
  assert.equal(progress(revised).approved, 0)
  assert.equal(approve(second, revised).status, 'waiting')
  const declined = run(second, 'decide_review', { ...ref(revised), decision: 'declined' })
  assert.equal(declined.status, 'declined')
  assert.equal(declined.decisions[3].comment, 'Add a date.')
})

test('removing and rejoining editors cannot complete a vote or restore old votes', () => {
  const { brand, team, run, policy, approve, progress } = setup()
  policy({ approvals: 'all' })
  const review = run(writer, 'request_review', draft)
  approve(owner, review)
  approve(second, review)
  team.pop()
  assert.equal(progress(review).approved, 1)
  assert.throws(() => approve(second, review), { status: 403 })
  resetEditorApprovals(brand)
  assert.equal(progress(review).approved, 0)
  assert.equal(progress(review).required, 2)
  assert.throws(() => approve(first, review, { approvalRound: 0 }), { status: 409 })
  assert.equal(approve(first, review).status, 'waiting')
  team.push(second)
  resetEditorApprovals(brand)
  assert.equal(progress(review).required, 3)
  assert.equal(progress(review).approved, 0)
  policy({ approvals: 3 })
  approve(second, review)
  team.pop()
  resetEditorApprovals(brand)
  assert.equal(progress(review).required, 3)
  assert.equal(progress(review).canApprove, false)
  assert.throws(() => approve(owner, review), { status: 409 })
  assert.equal(brand.reviews[0].status, 'waiting')
})

test('locks narrow eligibility, never lower fixed thresholds and invalidate votes even after unlock', () => {
  const { brand, run, policy, approve, progress } = setup()
  policy({ approvals: 2 })
  const { id } = run(owner, 'save_record', record)
  const change = { ...record, id, baseVersion: 1, body: '$25' }
  const review = run(writer, 'request_review', { ...draft, record: change })
  const lock = (locked: boolean) => run(owner, 'set_record_lock', { id, baseVersion: 1, locked })
  approve(first, review)
  lock(true)
  assert.equal(progress(review).eligible, 1)
  assert.equal(progress(review).approved, 0)
  assert.throws(() => approve(first, review), { status: 403 })
  assert.throws(() => approve(owner, review), { status: 409 })
  lock(false)
  assert.equal(approve(owner, review).status, 'waiting')
  lock(true)
  policy({ approvals: 'all' })
  assert.equal(progress(review).required, 1)
  assert.equal(approve(owner, review).status, 'approved')
  assert.equal(brand.entries[0].body, '$25')
})

test('blocking either side of a proposed move prevents votes even after human edits', () => {
  const { brand, run, policy, progress, approve } = setup()
  const entry = run(owner, 'save_record', record)
  const change = { ...record, id: entry.id, baseVersion: entry.version, section: 'goals' }
  policy({ approvals: 2 })
  const held = run(writer, 'request_review', { ...draft, record: change })
  approve(first, held)
  policy({ profile: 'blocked', goals: 'activity' })
  assert.equal(progress(held).approved, 0)
  assert.equal(progress(held).canApprove, false)
  assert.throws(() => approve(owner, held), { status: 403 })

  const edited = run(first, 'edit_review', { ...ref(held), body: '$25' })
  const latest = run(owner, 'edit_review', { ...ref(edited), body: '$30' })
  assert.equal(progress(latest).canApprove, false)
  assert.throws(() => approve(owner, latest), { status: 403 })
  policy({ profile: 'activity', goals: 'blocked', approvals: 'one' })
  const before = structuredClone(brand)
  assert.equal(progress(latest).canApprove, false)
  assert.throws(() => approve(second, latest), { status: 403 })
  assert.deepEqual(brand, before)
  assert.equal(brand.entries[0].section, 'profile')

  policy({ goals: 'inherit' })
  assert.equal(progress(latest).canApprove, true)
  assert.equal(brand.entries[0].version, 1)
  assert.equal(approve(owner, latest).status, 'approved')
  assert.equal(brand.entries[0].section, 'goals')
  assert.equal(brand.entries[0].body, '$30')
})

test('blocked Book rules allow send-back, decline and proposals authored by people', () => {
  const { brand, run, policy, progress, approve } = setup()
  const held = run(writer, 'request_review', { ...draft, record })
  policy({ default: 'blocked' })
  assert.throws(() => approve(owner, held), { status: 403 })
  const returned = run(first, 'decide_review', {
    ...ref(held),
    decision: 'changes_requested',
    comment: 'Check the price.',
  })
  assert.equal(run(owner, 'decide_review', { ...ref(returned), decision: 'declined' }).status, 'declined')
  assert.equal(brand.entries.length, 0)
  const human = run(first, 'request_review', { ...draft, record })
  const edited = run(second, 'edit_review', { ...ref(human), body: '$18' })
  assert.equal(progress(edited).canApprove, true)
  assert.equal(approve(owner, edited).status, 'approved')
  assert.equal(brand.entries[0].body, '$18')
})

test('stale records and changed work invalidate approval before and after partial votes', () => {
  const { brand, run, policy, approve, progress } = setup()
  policy({ approvals: 2 })
  const { id } = run(owner, 'save_record', record)
  const change = { ...record, id, baseVersion: 1, body: '$25' }
  const review = run(writer, 'request_review', { ...draft, record: change })
  approve(first, review)
  run(owner, 'save_record', { ...change, body: '$22' })
  assert.equal(progress(review).canApprove, false)
  assert.throws(() => approve(owner, review), { status: 409 })
  assert.equal(brand.entries[0].body, '$22')

  const task = run(owner, 'create_work', { title: draft.title })
  const claimed = run(writer, 'claim_work', ref(task))
  const waiting = run(writer, 'update_work', {
    ...ref(claimed),
    generation: claimed.generation,
    action: 'request_review',
    output: draft.body,
  })
  const content = brand.reviews.at(-1)!
  assert.equal(approve(first, content).status, 'waiting')
  assert.deepEqual(brand.work[0], waiting)
  assert.throws(() => run(writer, 'claim_work', ref(waiting)), { status: 409 })
  brand.work[0].version++
  assert.equal(progress(content).canApprove, false)
  assert.throws(() => approve(owner, content), { status: 409 })
  assert.equal(content.decisions.length, 1)
})

test('portable archives preserve votes as history only and do not install team-specific rules', async () => {
  const { brand, run, policy, approve } = setup()
  policy({ approvals: 2 })
  policy({ approvals: 'all' })
  const review = run(writer, 'request_review', { ...draft, record })
  approve(first, review)
  const archive = await exportBrand(brand, async () => new Uint8Array())
  const rules = JSON.parse(strFromU8(unzipSync(archive)['reviews/policy.json']))
  assert.equal(rules.approvals, 'all')
  assert.equal(rules.history.at(-1).approvals, 2)
  const restored = await importBrand(archive, 'new', async () => {})
  assert.equal(getReviewPolicy(restored).approvals, 'one')
  const copy = restored.reviews[0]
  assert.equal(copy.status, 'archived')
  assert.equal(copy.originalStatus, 'waiting')
  assert.equal(copy.decisions[0].partial, true)
  assert.equal(copy.decisions[0].policyVersion, 2)
  assert.equal(copy.decisions[0].required, 3)
  assert.throws(
    () =>
      tools.decide_review.run(context(restored, owner, [owner]), {
        ...ref(copy),
        decision: 'approved',
      }),
    { status: 409 },
  )
  assert.equal(restored.entries.length, 0)
})
