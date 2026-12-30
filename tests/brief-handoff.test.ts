import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '../src/domain/empty'
import type { Actor, Args, Work } from '../src/domain/types'
import { agentTools, context, tools } from '../src/server/catalog'

const owner: Actor = { id: 'owner', name: 'Reviewer', kind: 'person', role: 'owner' }
const writer: Actor = { id: 'writer', name: 'Writer', kind: 'agent', role: 'editor' }
const peer: Actor = { ...writer, id: 'peer' }

function setup() {
  const brand = empty('Studio')
  brand.agents = [writer, peer]
  const run = (actor: Actor, name: string, args: Args) => {
    const catalog = actor.kind === 'agent' ? agentTools : tools
    return structuredClone(catalog[name].run(context(brand, actor), { brandId: brand.id, ...args }))
  }
  const work = run(owner, 'queue_brief', { prompt: 'Write a headline' })
  function submit(actor: Actor, output: string) {
    const [job] = run(actor, 'list_briefs', {})
    const claim = run(actor, 'claim_brief', job)
    return run(actor, 'update_brief', { ...claim, action: 'request_review', output })
  }
  const { reviewId: id } = submit(writer, 'Early draft')
  const read = (actor: Actor) => run(actor, 'get_review', { id })
  const decide = (decision: string) =>
    run(owner, 'decide_review', { id, version: read(owner).version, decision, comment: 'Private note' })
  return { brand, run, submit, read, decide, id, work }
}

test('a revision transfers the approved brief to the last claiming agent, even across human edits', () => {
  const { run, submit, read, decide, id, work } = setup()
  const returned = decide('changes_requested')
  assert.throws(() => read(writer), { status: 409 })
  assert.throws(
    () =>
      run(peer, 'request_review', {
        id,
        version: returned.version,
        title: work.title,
        body: returned.body,
      }),
    { status: 409 },
  )
  assert.equal(submit(peer, 'Second draft').reviewId, id)
  const body = 'Edited headline'
  run(owner, 'edit_review', { id, version: read(owner).version, body })
  const approved = decide('approved')
  assert.throws(() => read(writer), { status: 403 })
  assert.throws(() => read({ ...peer, role: 'viewer' }), { status: 403 })
  assert.deepEqual(read(peer), {
    id,
    workId: work.id,
    version: approved.version,
    body,
    approvedAt: approved.decisions.at(-1).at,
  })
  assert.deepEqual(read(owner), approved)
})

test('a human taking over a returned brief leaves no agent entitled to the approved copy', () => {
  const { run, read, decide, work } = setup()
  decide('changes_requested')
  const [task] = run(owner, 'list_work', {})
  const claim = run(owner, 'claim_work', { id: work.id, version: task.version })
  run(owner, 'update_work', { ...claim, action: 'request_review', output: 'Human draft' })
  decide('approved')
  assert.throws(() => read(writer), { status: 403 })
})

test('a matching ID cannot bypass signed, current, generic Work checks', () => {
  const { brand, decide, read } = setup()
  decide('approved')
  const [task] = brand.work
  const [review] = brand.reviews
  for (const change of [
    { brief: false },
    { search: { simulated: true } },
    { social: true },
    { media: { kind: 'image', format: 'square', referenceIds: [] } },
    { parentId: 'parent' },
    { assigneeId: peer.id },
    { briefTargeted: true },
    { output: 'Different copy' },
    { status: 'cancelled' },
    { version: task.version + 1 },
  ] satisfies Partial<Work>[]) {
    brand.work[0] = { ...task, ...change }
    assert.throws(() => read(writer), JSON.stringify(change))
  }
  brand.work[0] = task
  const vote = review.decisions.at(-1)
  for (const change of [{ partial: true }, { actor: writer }, { version: review.version }]) {
    brand.reviews[0] = { ...review, decisions: [{ ...vote, ...change }] }
    assert.throws(() => read(writer), { status: 409 })
  }
  brand.reviews[0] = review
  brand.reviews.push({ ...review, id: 'later' })
  assert.throws(() => read(writer), { status: 409 })
})
