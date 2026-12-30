import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workTools, releaseAgent, visibleMessages } from '../src/domain/work'
import { reviewTools } from '../src/domain/reviews'
import type { Actor, Brand, Work } from '../src/domain/types'

const owner: Actor = { id: 'owner', name: 'Owner', kind: 'person', role: 'owner' }
const alice: Actor = { id: 'alice', name: 'Alice', kind: 'agent', role: 'editor' }
const bob: Actor = { ...alice, id: 'bob', name: 'Bob' }
const eve: Actor = { ...alice, id: 'eve', name: 'Eve' }
const ref = (w: Work) => ({ id: w.id, version: w.version, generation: w.generation })
function fixture() {
  const brand: Brand = {
    id: 'brand1',
    name: 'Spring',
    version: 1,
    createdAt: '',
    entries: [],
    work: [],
    reviews: [],
    messages: [],
    playbooks: [],
    events: [],
    assets: [],
    agents: [alice, bob, eve],
    settings: {},
  }
  const tools = { ...workTools, ...reviewTools }
  let now = '2027-01-12T13:00:00.000Z'
  const call = (actor: Actor, tool: string, args: Record<string, unknown> = {}) =>
    structuredClone(
      tools[tool].run(
        {
          actor,
          brand,
          now,
          event: (action, detail) => {
            brand.events.push({ id: crypto.randomUUID(), actor, at: now, action, detail })
          },
        },
        args,
      ),
    )
  const create = (title: string, extra = {}) => call(owner, 'create_work', { title, ...extra }) as Work
  const claim = (actor: Actor, w: Work) => call(actor, 'claim_work', ref(w)) as Work
  return {
    brand,
    call,
    create,
    claim,
    later() {
      now = '2027-01-12T13:30:00.000Z'
    },
  }
}

test('restart from durable checkpoint, fencing stale identities, generations and revisions', () => {
  const { create, call, claim, later, brand } = fixture()
  const job = create('Launch')
  const first = claim(alice, job)
  assert.throws(() => claim(bob, first), /active/)
  const saved = call(alice, 'update_work', {
    ...ref(first),
    action: 'checkpoint',
    checkpoint: 'Checked claims',
    next: 'Polish copy',
  })
  later()
  const before = structuredClone(brand)
  const handoff = call(bob, 'get_handoff', { id: job.id })
  assert.equal(handoff.work.status, 'open')
  assert.equal(handoff.work.next, 'Polish copy')
  assert.deepEqual(brand, before)
  assert.throws(() => call(alice, 'update_work', { ...ref(saved), action: 'renew' }), /claim/)
  const second = claim(bob, handoff.work)
  for (const [who, fields] of [
    [bob, { generation: saved.generation }],
    [bob, { version: saved.version }],
    [alice, {}],
  ] as const) {
    assert.throws(
      () => call(who, 'update_work', { ...ref(second), ...fields, action: 'complete' }),
      /claim|changed/,
    )
  }
  const done = call(bob, 'update_work', { ...ref(second), action: 'complete', output: 'Final copy' })
  assert.equal(done.status, 'completed')
  assert.equal(done.checkpoint, 'Checked claims')
  assert.throws(() => claim(alice, done), /closed/)
})

test('revoking an agent releases assignments and retains progress', () => {
  const { create, call, claim, brand } = fixture()
  const job = create('Hero image', { assigneeId: alice.id })
  assert.throws(() => claim(eve, job), /another agent/)
  const active = claim(alice, job)
  call(alice, 'update_work', { ...ref(active), action: 'checkpoint', checkpoint: 'Use the spring palette' })
  releaseAgent(brand, alice.id, '2027-01-12T13:05:00.000Z')
  const w = call(bob, 'get_handoff', { id: job.id }).work
  assert.equal(w.assigneeId, null)
  assert.equal(claim(bob, w).checkpoint, 'Use the spring palette')
})

test('parallel steps join after both required results, only one child level', () => {
  const { create, claim, call } = fixture()
  const parent = create('Launch')
  const copy = create('Copy', { parentId: parent.id })
  const image = create('Image', { parentId: parent.id })
  const join = create('Merge', { parentId: parent.id, dependsOn: [copy.id, image.id] })
  const integrator = claim(eve, parent)
  const a = claim(alice, copy)
  const b = claim(bob, image)
  assert.throws(() => create('Grandchild', { parentId: copy.id }), /top-level/)
  assert.throws(
    () => call(eve, 'update_work', { ...ref(integrator), action: 'complete', output: 'Done' }),
    /child/,
  )
  call(alice, 'update_work', { ...ref(a), action: 'complete', output: 'Done' })
  assert.throws(() => claim(eve, join), /prerequisite/)
  call(bob, 'update_work', { ...ref(b), action: 'complete', output: 'Done' })
  const combined = claim(eve, join)
  call(eve, 'update_work', { ...ref(combined), action: 'complete', output: 'Merged' })
  const complete = call(eve, 'update_work', { ...ref(integrator), action: 'complete', output: 'Ready' })
  assert.equal(complete.status, 'completed')
})

test('an owner can recover a cancelled prerequisite without bypassing any required work', () => {
  const { create, claim, call, brand } = fixture()
  const parent = claim(eve, create('Launch'))
  const first = claim(alice, create('Copy', { parentId: parent.id, assigneeId: alice.id }))
  const next = create('Schedule', { parentId: parent.id, dependsOn: [first.id] })
  const cancelled = call(eve, 'manage_work', { ...ref(first), action: 'cancel' })
  const reopen = (actor: Actor, step: Work) => call(actor, 'manage_work', { ...ref(step), action: 'reopen' })
  const finish = (actor: Actor, step: Work) =>
    call(actor, 'update_work', { ...ref(step), action: 'complete', output: 'Done' })
  assert.throws(() => finish(eve, parent), /child/)
  assert.throws(() => claim(bob, next), /prerequisite/)
  assert.throws(() => reopen(eve, cancelled), /owner/)
  assert.throws(() => reopen({ ...owner, role: 'editor' }, cancelled), /owner/)
  assert.throws(() => reopen(owner, first), /changed/)
  const reopened = reopen(owner, cancelled)
  assert.equal(brand.events.at(-1)?.action, 'work.reopen')
  assert.equal(reopened.status, 'open')
  assert.equal(reopened.assigneeId, null)
  assert.equal(reopened.claimantId, null)
  assert.throws(() => claim(bob, next), /prerequisite/)
  const renewed = claim(alice, reopened)
  assert.throws(() => finish(alice, { ...renewed, generation: first.generation }), /claim/)
  const complete = finish(alice, renewed)
  assert.throws(() => reopen(owner, complete), /cancelled/)
  finish(bob, claim(bob, next))
  assert.equal(finish(eve, parent).status, 'completed')
})

test('a cancelled parent reopens separately and withdrawn reviews still require fresh sign-off', () => {
  const { create, claim, call, brand } = fixture()
  const parent = create('Launch')
  const step = claim(alice, create('Caption', { parentId: parent.id }))
  call(alice, 'update_work', { ...ref(step), action: 'request_review', output: 'Draft' })
  const cancelled = call(owner, 'manage_work', { ...ref(parent), action: 'cancel' })
  const child = brand.work.find((w) => w.id === step.id)!
  const reopen = (task: Work) => call(owner, 'manage_work', { ...ref(task), action: 'reopen' })
  assert.throws(() => reopen(child), /parent/)
  reopen(cancelled)
  assert.equal(child.status, 'cancelled')
  const active = claim(bob, reopen(child))
  assert.equal(active.output, 'Draft')
  assert.equal(brand.reviews[0].status, 'withdrawn')
  assert.throws(() => call(bob, 'update_work', { ...ref(active), action: 'complete' }), /sign-off/)
  call(bob, 'update_work', { ...ref(active), action: 'request_review' })
  assert.equal(brand.reviews.at(-1)?.status, 'waiting')
})

test('cancellation invalidates child claims and open review requests', () => {
  const { create, claim, call } = fixture()
  const plan = create('Product launch')
  const a = claim(alice, create('Label', { parentId: plan.id }))
  const b = claim(bob, create('Photo', { parentId: plan.id }))
  call(alice, 'update_work', { ...ref(a), action: 'request_review', output: 'Original' })
  assert.throws(() => call(eve, 'manage_work', { ...ref(plan), action: 'cancel' }), /lead/)
  call(owner, 'manage_work', { ...ref(plan), action: 'cancel' })
  assert.throws(() => call(bob, 'update_work', { ...ref(b), action: 'complete', output: 'Photo' }), /changed/)
  assert.equal(call(alice, 'get_handoff', { id: a.id }).reviews[0].status, 'withdrawn')
})

test('review feedback follows the work across claimants and only the approved output can finish', () => {
  const { create, claim, call, brand } = fixture()
  const active = claim(alice, create('Caption'))
  const waiting = call(alice, 'update_work', {
    ...ref(active),
    action: 'request_review',
    output: 'Old price',
  })
  assert.equal(waiting.claimantId, null)
  assert.throws(() => claim(bob, waiting), /review/)
  const review = brand.reviews[0]
  const [related] = call(bob, 'get_handoff', { id: active.id }).brief.work
  assert.deepEqual(related, {
    id: active.id,
    title: 'Caption',
    version: waiting.version,
    status: 'open',
    reviewId: review.id,
    reviewStatus: 'waiting',
  })
  call(owner, 'decide_review', {
    id: review.id,
    version: review.version,
    decision: 'changes_requested',
    comment: 'Use Jan rate.',
  })
  const handoff = call(bob, 'get_handoff', { id: active.id })
  assert.equal(handoff.brief.work[0].reviewStatus, 'changes_requested')
  assert.equal(handoff.reviews[0].decisions[0].comment, 'Use Jan rate.')
  const next = claim(bob, handoff.work)
  const updated = call(bob, 'update_work', { ...ref(next), action: 'request_review', output: 'New price' })
  assert.equal(brand.reviews.length, 1)
  call(owner, 'decide_review', { id: review.id, version: review.version, decision: 'approved' })
  const accepted = claim(alice, updated)
  assert.throws(
    () => call(alice, 'update_work', { ...ref(accepted), action: 'complete', output: 'Different price' }),
    /sign-off/,
  )
  assert.equal(call(alice, 'update_work', { ...ref(accepted), action: 'complete' }).output, 'New price')
})

test('private messages remain private, even in exported handoffs and event detail', () => {
  const { create, call, brand } = fixture()
  const job = create('Launch')
  const one = call(alice, 'send_message', { body: 'Private draft', workId: job.id, to: bob.id })
  const two = call(alice, 'send_message', { body: 'Shared evidence', workId: job.id })
  assert.equal(visibleMessages(brand, eve).length, 1)
  assert.equal(call(eve, 'list_messages').messages[0].id, two.id)
  assert.equal(call(bob, 'list_messages', { after: one.id }).cursor, two.id)
  assert.throws(() => call(eve, 'list_messages', { after: one.id }), /cursor/)
  assert.throws(
    () => call(eve, 'send_message', { replyTo: one.id, body: 'Copy', workId: job.id }),
    /conversation/,
  )
  assert.throws(() => call(alice, 'send_message', { to: 'unknown', body: 'Test' }), /agent/)
  assert.doesNotMatch(JSON.stringify(call(alice, 'get_handoff', { id: job.id })), /Private draft/)
  assert.doesNotMatch(JSON.stringify(brand.events), /Private draft/)
})

test('negotiated swap is atomic, remains unclaimed and resets the old claims', () => {
  const { create, call, brand } = fixture()
  const a = create('Interviews', { assigneeId: alice.id })
  const b = create('Email', { assigneeId: bob.id })
  const offer = call(alice, 'propose_assignment', {
    ...ref(a),
    to: bob.id,
    swapId: b.id,
    swapVersion: b.version,
    reason: 'Swap?',
  })
  assert.throws(
    () => call(eve, 'respond_to_assignment', { ...ref(offer), offerId: offer.offer.id, decision: 'accept' }),
    /answer/,
  )
  const counter = call(bob, 'respond_to_assignment', {
    ...ref(offer),
    offerId: offer.offer.id,
    decision: 'counter',
    reason: 'I can do it on Tuesday.',
  })
  const done = call(alice, 'respond_to_assignment', {
    ...ref(counter),
    offerId: counter.offer.id,
    decision: 'accept',
  })
  assert.equal(done.assigneeId, bob.id)
  assert.equal(brand.work.find((w) => w.id === b.id)?.assigneeId, alice.id)
  assert.ok(brand.work.every((w) => w.status === 'open' && w.generation > 0 && !w.offer))
})

test('stale offers cannot partially transfer work', () => {
  const { create, call, claim, brand } = fixture()
  const a = create('Interviews', { assigneeId: alice.id })
  const b = create('Email', { assigneeId: bob.id })
  const offer = call(alice, 'propose_assignment', {
    ...ref(a),
    to: bob.id,
    swapId: b.id,
    swapVersion: b.version,
    reason: 'Swap?',
  })
  claim(bob, b)
  const saved = structuredClone(brand)
  assert.throws(() =>
    call(bob, 'respond_to_assignment', { ...ref(offer), offerId: offer.offer.id, decision: 'accept' }),
  )
  assert.deepEqual(brand, saved)
})

test('an agent can answer the human who sent it a private message without disclosing the reply', () => {
  const { call, create } = fixture()
  const work = create('Find quotes')
  const original = call(owner, 'send_message', { body: 'Are quotes ready?', workId: work.id, to: alice.id })
  const reply = call(alice, 'send_message', { body: 'Yes', replyTo: original.id })
  assert.equal(reply.to, owner.id)
  assert.equal(reply.workId, work.id)
  assert.equal(call(owner, 'list_messages').messages.length, 2)
  assert.equal(call(eve, 'list_messages').messages.length, 0)
  assert.throws(
    () => call(alice, 'send_message', { body: 'Forward', replyTo: original.id, to: bob.id }),
    /original/,
  )
})

test('the next worker sees whether to claim, wait or continue and has a current brief', () => {
  const { call, claim, create } = fixture()
  const task = create('Positioning')
  const args = { id: task.id }
  const first = call(alice, 'get_handoff', args)
  assert.equal(first.next, 'claim')
  assert.equal(first.brief.task, 'Positioning')
  const active = claim(alice, task)
  assert.equal(call(bob, 'get_handoff', args).next, 'claimed_by_other')
  assert.equal(call(alice, 'get_handoff', args).next, 'continue')
  call(alice, 'update_work', { ...ref(active), action: 'request_review', output: 'Proposal' })
  assert.equal(call(bob, 'get_handoff', args).next, 'waiting_for_review')
})

test('explicitly cleared text cannot submit a previous draft for review', () => {
  const { create, claim, call, brand } = fixture()
  const held = claim(alice, create('Revise announcement'))
  const saved = call(alice, 'update_work', { ...ref(held), action: 'checkpoint', output: 'Old draft' })
  assert.throws(
    () => call(alice, 'update_work', { ...ref(saved), action: 'request_review', output: '' }),
    /result/,
  )
  assert.equal(brand.reviews.length, 0)
})
