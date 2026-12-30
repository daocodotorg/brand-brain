import test from 'node:test'
import assert from 'node:assert/strict'
import type { Actor, Args, Brand } from '../src/domain/types'
import { getReviewPolicy, reviewTools } from '../src/domain/reviews'
import { saveRecord } from '../src/domain/knowledge'

const owner: Actor = { id: 'o', name: 'Owner', kind: 'person', role: 'owner' }
const editor: Actor = { id: 'e', name: 'Editor', kind: 'person', role: 'editor' }
const viewer: Actor = { id: 'v', name: 'Viewer', kind: 'person', role: 'viewer' }
const agent: Actor = { id: 'a', name: 'Agent', kind: 'agent', role: 'editor' }

function setup() {
  const brand: Brand = {
    id: 'b',
    name: 'Brand',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    entries: [],
    work: [],
    reviews: [],
    messages: [],
    playbooks: [],
    events: [],
    assets: [],
    agents: [],
    settings: {},
  }
  let tick = 0
  const ctx = (actor: Actor) => {
    const now = new Date(Date.UTC(2026, 0, 2, 0, 0, tick++)).toISOString()
    return {
      brand,
      actor,
      now,
      event: (action: string, detail: string) => {
        brand.events.push({ id: crypto.randomUUID(), at: now, actor, action, detail })
      },
    }
  }
  const run = (actor: Actor, tool: string, args: Args = {}) => reviewTools[tool]!.run(ctx(actor), args)
  const save = (record: Args) => saveRecord(ctx(owner), record)
  return { brand, run, save }
}
const record = { section: 'profile', title: 'Price', body: 'The plan costs $20.' }
const proposal = { title: 'Record the price', body: 'Confirmed on the site.', record }
const status = (code: number) => (error: any) => error.status === code

test('an agent change waits by default and is saved only when a person approves', () => {
  const { brand, run } = setup()
  const review = run(agent, 'request_review', proposal)
  assert.equal(review.status, 'waiting')
  assert.equal(brand.entries.length, 0)
  const decided = run(editor, 'decide_review', { id: review.id, version: 1, decision: 'approved' })
  assert.equal(decided.status, 'approved')
  assert.equal(brand.entries.length, 1)
  assert.equal(brand.entries[0]!.body, record.body)
  assert.equal(decided.resultId, brand.entries[0]!.id)
})

test('agents and viewers cannot decide or change rules, even with an owner role on the agent', () => {
  const { brand, run } = setup()
  const { id } = run(agent, 'request_review', proposal)
  for (const actor of [agent, { ...agent, role: 'owner' as const }, viewer]) {
    assert.throws(() => run(actor, 'decide_review', { id, version: 1, decision: 'approved' }), status(403))
    assert.throws(() => run(actor, 'set_review_policy', { version: 0, default: 'activity' }), status(403))
  }
  assert.throws(() => run(editor, 'set_review_policy', { version: 0, default: 'activity' }), status(403))
  assert.throws(() => run(viewer, 'request_review', proposal), status(403))
  assert.equal(brand.entries.length, 0)
})

test('a second decision cannot apply the change twice', () => {
  const { brand, run } = setup()
  const { id } = run(agent, 'request_review', proposal)
  run(owner, 'decide_review', { id, version: 1, decision: 'approved' })
  assert.throws(() => run(editor, 'decide_review', { id, version: 1, decision: 'approved' }), status(409))
  assert.throws(() => run(editor, 'decide_review', { id, version: 2, decision: 'declined' }), status(409))
  assert.equal(brand.entries.length, 1)
})

test('requested changes need a note, and a revision invalidates the version already read', () => {
  const { brand, run } = setup()
  const { id } = run(agent, 'request_review', proposal)
  assert.throws(
    () => run(owner, 'decide_review', { id, version: 1, decision: 'changes_requested' }),
    status(400),
  )
  run(owner, 'decide_review', { id, version: 1, decision: 'changes_requested', comment: 'It is $25.' })
  assert.throws(() => run(owner, 'decide_review', { id, version: 2, decision: 'approved' }), status(409))
  const revised = run({ ...agent, id: 'a2' }, 'request_review', {
    ...proposal,
    id,
    version: 2,
    record: { ...record, body: 'The plan costs $25.' },
  })
  assert.equal(revised.version, 3)
  assert.equal(revised.revisions[0].record.body, record.body)
  assert.equal(revised.decisions[0].comment, 'It is $25.')
  assert.throws(() => run(owner, 'decide_review', { id, version: 2, decision: 'approved' }), status(409))
  run(owner, 'decide_review', { id, version: 3, decision: 'approved' })
  assert.equal(brand.entries[0]!.body, 'The plan costs $25.')
})

test('approval is refused when the record changed after the proposal', () => {
  const { brand, run, save } = setup()
  const entry = save(record)
  const review = run(agent, 'request_review', {
    ...proposal,
    record: { ...record, id: entry.id, baseVersion: 1, body: 'Agent copy' },
  })
  assert.equal(review.previous.body, record.body)
  save({ ...record, id: entry.id, baseVersion: 1, body: 'Human copy' })
  assert.throws(
    () => run(owner, 'decide_review', { id: review.id, version: 1, decision: 'approved' }),
    status(409),
  )
  assert.equal(brand.reviews[0]!.status, 'waiting')
  assert.equal(brand.entries[0]!.body, 'Human copy')
})

test('owner rules apply per section and relaxing them never releases held work', () => {
  const { brand, run } = setup()
  const held = run(agent, 'request_review', proposal)
  run(owner, 'set_review_policy', {
    version: 0,
    default: 'notify',
    learnings: 'activity',
    guidelines: 'blocked',
  })
  assert.equal(brand.reviews.find((r) => r.id === held.id)!.status, 'waiting')
  assert.equal(brand.entries.length, 0)
  assert.equal(run(agent, 'request_review', { ...proposal, id: held.id, version: 1 }).status, 'waiting')

  assert.equal(run(agent, 'request_review', proposal).status, 'applied')
  assert.equal(brand.reviews.length, 2)
  assert.equal(
    run(agent, 'request_review', { ...proposal, record: { ...record, section: 'learnings' } }).status,
    'applied',
  )
  assert.equal(brand.reviews.length, 2)
  assert.equal(brand.entries.length, 2)
  assert.ok(brand.events.some((e) => e.action === 'review.automatic'))
  assert.throws(
    () => run(agent, 'request_review', { ...proposal, record: { ...record, section: 'guidelines' } }),
    status(403),
  )
})

test('moving a record to a permissive section keeps the stricter rule', () => {
  const { brand, run, save } = setup()
  const entry = save(record)
  run(owner, 'set_review_policy', { version: 0, learnings: 'activity' })
  const review = run(agent, 'request_review', {
    ...proposal,
    record: { ...record, id: entry.id, baseVersion: 1, section: 'learnings' },
  })
  assert.equal(review.status, 'waiting')
  assert.equal(brand.entries[0]!.section, 'profile')
})

test('approval credits both people, and a locked record needs the owner even under a permissive rule', () => {
  const { brand, run, save } = setup()
  const entry = save(record)
  brand.entries[0]!.locked = true
  run(owner, 'set_review_policy', { version: 0, default: 'activity' })
  const review = run(agent, 'request_review', {
    ...proposal,
    record: { ...record, id: entry.id, baseVersion: 1, body: 'New price' },
  })
  assert.equal(review.status, 'waiting')
  assert.throws(
    () => run(editor, 'decide_review', { id: review.id, version: 1, decision: 'approved' }),
    status(403),
  )
  run(owner, 'decide_review', { id: review.id, version: 1, decision: 'approved' })
  const revision = brand.entries[0]!.revisions.at(-1)
  assert.equal(revision.author.id, owner.id)
  assert.equal(revision.proposedBy.id, agent.id)
  assert.equal(revision.reviewId, review.id)
})

test('proposals that cannot be saved or change nothing are refused at submission', () => {
  const { brand, run, save } = setup()
  const entry = save(record)
  assert.throws(
    () => run(agent, 'request_review', { ...proposal, record: { ...record, effectiveFrom: 'soon' } }),
    status(400),
  )
  assert.throws(
    () => run(agent, 'request_review', { ...proposal, record: { ...record, id: entry.id, baseVersion: 1 } }),
    status(400),
  )
  assert.equal(
    run(agent, 'request_review', { ...proposal, record: JSON.stringify(record) }).status,
    'waiting',
  )
  assert.equal(brand.reviews.length, 1)
  assert.equal(brand.entries.length, 1)
})

test('policy edits are versioned, keep history and can limit decisions to the owner', () => {
  const { brand, run } = setup()
  run(owner, 'set_review_policy', { version: 0, approver: 'owner', goals: 'activity' })
  assert.throws(() => run(owner, 'set_review_policy', { version: 0, default: 'activity' }), status(409))
  assert.throws(() => run(owner, 'set_review_policy', { version: 1, default: 'whatever' }), status(400))
  const policy = run(owner, 'set_review_policy', { version: 1, goals: 'inherit' })
  assert.deepEqual(policy.sections, {})
  assert.equal(policy.history.length, 2)
  assert.equal(getReviewPolicy(brand).approver, 'owner')
  const { id } = run(agent, 'request_review', proposal)
  assert.throws(() => run(editor, 'decide_review', { id, version: 1, decision: 'approved' }), status(403))
})

test('content approval records sign-off without touching knowledge, and hidden fields are dropped', () => {
  const { brand, run } = setup()
  run(owner, 'set_review_policy', { version: 0, default: 'activity' })
  const content = run(agent, 'request_review', { title: 'Launch post', body: 'Hello.' })
  assert.equal(content.status, 'waiting')
  assert.equal(
    run(owner, 'decide_review', { id: content.id, version: 1, decision: 'approved' }).status,
    'approved',
  )
  assert.equal(brand.entries.length, 0)
  run(owner, 'set_review_policy', { version: 1, default: 'ask' })
  const hidden = run(agent, 'request_review', { ...proposal, record: { ...record, approvedBy: 'Owner' } })
  assert.equal('approvedBy' in hidden.record, false)
})

test('archive requests always wait, preserve the original text and reject stale approvals', () => {
  const { brand, run, save } = setup()
  const { id } = save(record)
  brand.settings.reviewPolicy = { ...getReviewPolicy(brand), default: 'activity' }
  const args = { id, baseVersion: 1, reason: 'Old pricing' }
  const request = run(agent, 'propose_archive', args)
  assert.equal(request.status, 'waiting')
  assert.equal(request.record.archive, true)
  assert.equal(brand.entries[0].archived, false)
  const decision = { id: request.id, version: 1, decision: 'approved' }
  assert.throws(() => run(owner, 'edit_review', { id: request.id, version: 1, body: 'Replace' }), status(409))
  save({ ...record, id, baseVersion: 1, body: 'New price' })
  assert.throws(() => run(owner, 'decide_review', decision), status(409))
  const next = run(agent, 'propose_archive', { ...args, baseVersion: 2 })
  run(owner, 'decide_review', { ...decision, id: next.id })
  assert.equal(brand.entries[0].archived, true)
  assert.equal(brand.entries[0].body, 'New price')
  const archived = brand.entries[0].revisions?.at(-1)
  assert.equal(archived?.reviewId, next.id)
  assert.equal(archived?.proposedBy?.id, agent.id)
  brand.settings.reviewPolicy.default = 'blocked'
  const other = save({ ...record, title: 'Another' })
  assert.throws(() => run(agent, 'propose_archive', { ...args, id: other.id }), status(403))
})
