import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Actor, Args, Brand, Review, Work } from '../src/domain/types'
import { exportBrand, importBrand } from '../src/server/archive'
import { empty } from '../src/server/db'
import { agentTools, context, tools } from '../src/server/tools'

const owner: Actor = { id: 'owner', name: 'Owner', role: 'owner', kind: 'person' }
const editor: Actor = { id: 'editor', name: 'Editor', role: 'editor', kind: 'person' }
const viewer: Actor = { id: 'viewer', name: 'Viewer', role: 'viewer', kind: 'person' }
const writer: Actor = { id: 'writer', name: 'Writer', role: 'editor', kind: 'agent' }
const draft = { title: 'Launch announcement', body: 'Draft' }
const fact = { title: 'Price', section: 'profile', body: '$10', tags: ['billing'] }
const ref = ({ id, version }: Review | Work) => ({ id, version })
const claim = (work: Work) => ({ ...ref(work), generation: work.generation })

function setup(brand: Brand = empty('Example')) {
  const run = (actor: Actor, name: string, args: Args) =>
    structuredClone(tools[name].run(context(brand, actor), { brandId: brand.id, ...args }))
  function reject(actor: Actor, args: Args, status: number, name = 'edit_review') {
    const before = structuredClone(brand)
    assert.throws(() => run(actor, name, args), { status })
    assert.deepEqual(brand, before)
  }
  function submitWork() {
    const task = run(owner, 'create_work', { title: draft.title })
    const active = run(writer, 'claim_work', ref(task))
    const work = run(writer, 'update_work', {
      ...claim(active),
      action: 'request_review',
      output: draft.body,
      checkpoint: 'Evidence checked',
    })
    return { work, review: structuredClone(brand.reviews.at(-1)!) }
  }
  return { brand, run, reject, submitWork }
}

test('only current human decision-makers can edit, and the tool is absent from MCP', () => {
  const { run, reject } = setup()
  assert.equal(tools.edit_review.write, true)
  assert.equal(Object.hasOwn(agentTools, 'edit_review'), false)
  assert.ok(!run(writer, 'list_capabilities', {}).includes('edit_review'))
  const review = run(writer, 'request_review', draft)
  const edit = { ...ref(review), body: 'Corrected' }
  reject(writer, edit, 403)
  reject({ ...writer, role: 'owner' }, edit, 403)
  reject(viewer, edit, 403)
  run(owner, 'set_review_policy', { version: 0, approver: 'owner' })
  reject(editor, edit, 403)
  assert.equal(run(owner, 'edit_review', edit).version, 2)
})

test('content edits create attributed waiting versions and invalidate stale edits and decisions', () => {
  const { brand, run, reject } = setup()
  const first = run(writer, 'request_review', draft)
  const edit = { ...ref(first), body: '  Edited draft  ', requestId: 'retry-id' }
  const second = run(editor, 'edit_review', edit)
  assert.equal(second.id, first.id)
  assert.equal(second.version, 2)
  assert.equal(second.status, 'waiting')
  assert.equal(second.body, 'Edited draft')
  assert.deepEqual(second.decisions, [])
  assert.deepEqual(second.submittedBy, editor)
  assert.deepEqual(second.revisions[0].submittedBy, writer)
  assert.equal(second.revisions[0].at, first.updatedAt)
  assert.equal(second.revisions[0].body, first.body)
  assert.equal(brand.events[0].action, 'review.edited')
  assert.deepEqual(brand.events[0].actor, editor)
  reject(owner, edit, 409)
  reject(owner, { ...ref(first), decision: 'approved' }, 409, 'decide_review')
  const third = run(owner, 'edit_review', { ...ref(second), body: 'Final' })
  assert.deepEqual(
    third.revisions.map((r: Review) => [r.version, r.body, r.submittedBy.id]),
    [
      [1, 'Draft', writer.id],
      [2, 'Edited draft', editor.id],
    ],
  )
  const approved = run(editor, 'decide_review', { ...ref(third), decision: 'approved' })
  assert.equal(approved.decisions[0].version, 3)
  reject(owner, { ...ref(approved), body: 'Too late' }, 409)
  assert.deepEqual(brand.entries, [])
  assert.deepEqual(brand.work, [])
})

test('bad input, other brands and attempted target changes leave no history or side effects', () => {
  const { brand, run, reject } = setup()
  const edit = { ...ref(run(writer, 'request_review', draft)), body: 'Updated' }
  for (const body of [undefined, null, {}, 5, '', ' \n ', ' Draft ', 'x'.repeat(100_001)])
    reject(editor, { ...edit, body }, 400)
  for (const version of [undefined, '1', 0, 1.5]) reject(editor, { ...edit, version }, 400)
  for (const extra of [{ record: fact }, { title: 'Other' }, { workId: 'foreign' }, { id: ' ' }])
    reject(editor, { ...edit, ...extra }, 400)
  reject(editor, { ...edit, brandId: 'other' }, 403)
  setup().reject(editor, edit, 404)
  assert.equal(brand.reviews[0].version, 1)
})

test('knowledge edits preserve the explanation, base and metadata until explicit approval', () => {
  const { brand, run, reject } = setup()
  const entry = run(owner, 'save_record', fact)
  const record = {
    ...fact,
    id: entry.id,
    baseVersion: 1,
    body: '$12',
    source: 'Price list',
    key: 'price',
    tags: ['plan'],
    effectiveFrom: '2030-01-01',
  }
  const proposal = { title: 'New price', body: 'Annual change', record }
  const first = run(writer, 'request_review', proposal)
  const original = structuredClone(brand.entries)
  const edited = run(editor, 'edit_review', { ...ref(first), body: '$13' })
  assert.deepEqual(brand.entries, original)
  assert.deepEqual(edited.record, { ...record, body: '$13' })
  assert.equal(edited.body, proposal.body)
  assert.equal(edited.title, proposal.title)
  assert.deepEqual(edited.previous, first.previous)
  assert.deepEqual(edited.revisions[0].record, first.record)
  assert.deepEqual(edited.revisions[0].previous, first.previous)
  const live = brand.reviews[0]
  assert.notEqual(live.revisions[0].record.tags, live.record.tags)
  assert.notEqual(live.revisions[0].previous, live.previous)
  reject(owner, { ...ref(first), decision: 'approved' }, 409, 'decide_review')
  run(owner, 'decide_review', { ...ref(edited), decision: 'approved' })
  assert.equal(brand.entries.length, 1)
  assert.equal(brand.entries[0].body, '$13')
  assert.equal(brand.entries[0].version, 2)
  const saved = brand.entries[0].revisions.at(-1)
  assert.deepEqual(saved.proposedBy, editor)
  assert.deepEqual(saved.author, owner)
})

test('knowledge edits recheck the live lock and reject obsolete, missing and unchanged targets', () => {
  const { brand, run, reject } = setup()
  const { id } = run(owner, 'save_record', fact)
  const base = { ...fact, id, baseVersion: 1 }
  const review = run(writer, 'request_review', { ...draft, record: { ...base, body: '$12' } })
  reject(editor, { ...ref(review), body: fact.body }, 400)
  run(owner, 'set_record_lock', { id, baseVersion: 1, locked: true })
  const edit = { ...ref(review), body: '$15' }
  reject(editor, edit, 403)
  const edited = run(owner, 'edit_review', edit)
  assert.equal(brand.entries[0].body, fact.body)
  run(owner, 'save_record', { ...base, body: '$20' })
  reject(owner, { ...ref(edited), body: '$21' }, 409)
  brand.entries = []
  reject(owner, { ...ref(edited), body: '$22' }, 404)
})

test('a linked edit updates only its task and only the approved output can finish', () => {
  const { brand, run, reject, submitWork } = setup()
  const { work, review } = submitWork()
  const other = submitWork()
  const edited = run(editor, 'edit_review', { ...ref(review), body: 'Edited copy' })
  const task = run(writer, 'get_handoff', { id: work.id }).work
  assert.equal(task.output, edited.body)
  assert.equal(task.version, work.version + 1)
  assert.equal(task.generation, work.generation)
  assert.equal(task.savedBy, editor.name)
  assert.equal(task.savedAt, edited.updatedAt)
  assert.equal(task.updatedAt, edited.updatedAt)
  assert.equal(task.checkpoint, work.checkpoint)
  assert.deepEqual(
    brand.work.find((w) => w.id === other.work.id),
    other.work,
  )
  reject(writer, ref(task), 409, 'claim_work')
  run(owner, 'decide_review', { ...ref(edited), decision: 'approved' })
  reject(writer, ref(work), 409, 'claim_work')
  const active = run(writer, 'claim_work', ref(task))
  const complete = { ...claim(active), action: 'complete' }
  reject(writer, { ...complete, output: draft.body }, 409, 'update_work')
  const done = run(writer, 'update_work', complete)
  assert.equal(done.status, 'completed')
  assert.equal(done.output, 'Edited copy')
})

test('stale, missing, superseded or closed work and oversized output cannot be partially edited', () => {
  const { brand, reject, submitWork } = setup()
  const { work, review } = submitWork()
  const edit = { ...ref(review), body: 'Changed' }
  reject(editor, { ...edit, body: 'x'.repeat(20_001) }, 400)
  for (const changed of [
    { output: 'Another draft' },
    { version: work.version + 1 },
    ...['claimed', 'paused', 'cancelled', 'completed'].map((status) => ({ status })),
  ]) {
    brand.work[0] = { ...work, ...changed }
    reject(editor, edit, 409)
  }
  brand.work = []
  reject(editor, edit, 409)
  brand.work = [work]
  brand.reviews.push({ ...review, id: 'newer' })
  reject(editor, edit, 409)
})

test('sending edited work back preserves the human version, feedback and agent resubmission', () => {
  const { brand, run, reject, submitWork } = setup()
  const { work, review } = submitWork()
  delete brand.reviews[0].workVersion // A review created before task versions were recorded.
  const edited = run(editor, 'edit_review', { ...ref(review), body: 'Keep this paragraph' })
  const sent = run(owner, 'decide_review', {
    ...ref(edited),
    decision: 'changes_requested',
    comment: 'Add the date',
  })
  reject(editor, { ...ref(sent), body: 'Bypass feedback' }, 409)
  const handoff = run(writer, 'get_handoff', { id: work.id })
  const active = run(writer, 'claim_work', ref(handoff.work))
  run(writer, 'update_work', { ...claim(active), action: 'request_review', output: 'Date added' })
  const revised = brand.reviews[0]
  assert.equal(brand.reviews.length, 1)
  assert.equal(revised.status, 'waiting')
  assert.equal(revised.revisions.at(-1).body, edited.body)
  assert.deepEqual(revised.revisions.at(-1).submittedBy, editor)
  assert.equal(revised.decisions[0].comment, 'Add the date')
  assert.deepEqual(revised.submittedBy, writer)
  const final = run(owner, 'edit_review', { ...ref(revised), body: 'Final copy' })
  const declined = run(owner, 'decide_review', { ...ref(final), decision: 'declined' })
  reject(editor, { ...ref(declined), body: 'Too late' }, 409)
})

test('new knowledge edits and authors survive an archive round trip without granting edit rights', async () => {
  const { brand, run } = setup()
  const request = run(writer, 'request_review', { ...draft, record: fact })
  const edited = run(editor, 'edit_review', { ...ref(request), body: '$17' })
  assert.deepEqual(brand.entries, [])
  const zip = await exportBrand(brand, async () => assert.fail('No assets'))
  const restored = await importBrand(zip, 'copy', async () => assert.fail('No assets'))
  const review = restored.reviews[0]
  assert.equal(review.status, 'archived')
  assert.deepEqual(review.submittedBy, editor)
  assert.equal(review.record.body, '$17')
  assert.deepEqual(review.revisions[0].submittedBy, writer)
  assert.deepEqual(review.revisions[0].record, fact)
  assert.equal(restored.events[0].action, 'review.edited')
  setup(restored).reject(owner, { ...ref(edited), body: 'Do not revive' }, 409)
})
