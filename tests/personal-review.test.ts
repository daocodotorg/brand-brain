import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '../src/domain/empty'
import type { Actor, Args } from '../src/domain/types'
import { personalReview } from '../src/domain/personalReview'
import { agentTools, context, tools } from '../src/server/catalog'

const owner: Actor = { id: 'owner', name: 'Owner', kind: 'person', role: 'owner' }
const editor: Actor = { ...owner, id: 'other', role: 'editor' }
const agent: Actor = { ...editor, id: 'agent', kind: 'agent' }
function fixture() {
  const brand = empty('Studio')
  const ctx = context(brand, owner, [owner, editor])
  const call = (actor: Actor, name: string, args: Args = {}) =>
    structuredClone(tools[name].run({ ...ctx, actor }, args))
  const preference = (actor: Actor, mode: string, version = 0) =>
    call(actor, 'set_personal_review', {
      mode,
      version,
      reason: 'Check all factual claims',
      personId: 'other',
    })
  const queue = (actor: Actor) => call(actor, 'queue_brief', { prompt: 'Draft a note' })
  const finish = (work: Args, action: string) => {
    const { id, version, generation } = call(agent, 'claim_brief', { id: work.id, version: work.version })
    return call(agent, 'update_brief', { id, version, generation, action, output: 'Draft from the agent' })
  }
  return { brand, call, preference, queue, finish }
}

test('only authenticated writers can update their own review choice', () => {
  const { brand, call, preference } = fixture()
  assert.equal(agentTools.set_personal_review, undefined)
  for (const actor of [agent, { ...owner, role: 'viewer' as const }])
    assert.throws(() => preference(actor, 'skip'), /Editor access/)
  assert.throws(() => preference(owner, 'bad'), /preference/)
  assert.throws(() =>
    call(owner, 'set_personal_review', { mode: 'require', version: 0, reason: 'x'.repeat(241) }),
  )
  preference(owner, 'require')
  assert.throws(() => preference(owner, 'skip'), /Refresh/)
  assert.equal(personalReview(brand, editor.id).mode, 'default')
  assert.equal(personalReview(brand, owner.id).mode, 'require')
})

test('each request keeps its own decision path even when preferences change', () => {
  const { brand, call, preference, queue, finish } = fixture()
  preference(owner, 'require')
  const required = queue(owner)
  preference(owner, 'skip', 1)
  const skipped = queue(owner)
  const ordinary = queue(editor)
  const list = call(agent, 'list_briefs')
  assert.equal(list[0].agentReview, 'require')
  assert.equal(list[0].reviewReason, 'Check all factual claims')
  assert.equal(list[2].agentReview, undefined)
  const pending = finish(required, 'complete')
  assert.equal(pending.status, 'open')
  assert.equal(brand.reviews[0].id, pending.reviewId)
  assert.equal(brand.reviews[0].status, 'waiting')
  const done = finish(skipped, 'request_review')
  assert.equal(done.status, 'completed')
  assert.equal(done.reviewSkipped, true)
  assert.equal(done.reviewId, undefined)
  assert.equal(finish(ordinary, 'complete').reviewSkipped, undefined)
  assert.equal(brand.reviews.length, 1)
})

test('a module or private media request never inherits ordinary Work review exemptions', () => {
  const { brand, call, preference } = fixture()
  preference(owner, 'skip')
  const task = call(owner, 'create_work', { title: 'Review queue eligibility' })
  brand.modules = { search: { id: 'current', version: 1 } }
  brand.work[0].search = { simulated: true, installationId: 'current' }
  assert.throws(
    () => call(owner, 'manage_work', { action: 'queue_agent', id: task.id, version: task.version }),
    { status: 409 },
  )
  assert.equal(brand.work[0].agentReview, undefined)
  const job = call(owner, 'request_media', {
    kind: 'image',
    format: 'square',
    prompt: 'Coffee in the morning',
  })
  assert.equal(job.agentReview, undefined)
})
