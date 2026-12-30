import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { digest, gateway, token } from '../src/cloud/auth'
import { accessHash } from '../src/cloud/mcpOAuth'
import { exportBrand, importBrand } from '../src/server/archive'
import type { Args } from '../src/domain/types'
import { call, origin, setup } from './cloudMcpFixture'

const fact = { title: 'Roast day', section: 'profile', body: 'We roast on Friday.', source: 'Owner' }
const draft = { title: 'Roastery update', body: fact.body }
async function fixture(t: TestContext) {
  const f = await setup(t)
  const { brandId, human, client } = f
  const person = await f.f.t.run(async ({ db }) => (await db.query('people').unique())!._id)
  const raw = 'dbm_' + token()
  await gateway('agent:create', {
    person,
    brandId,
    name: 'Writer',
    hash: accessHash(raw),
    modules: [],
    proposals: true,
    independent: true,
    oauth: {
      client: 'citation-test',
      resource: origin + '/mcp',
      accessExpires: Date.now() + 900_000,
      refreshHash: digest(token()),
    },
  })
  const sdk = await client(raw, true)
  const invoke = (name: string, args: Args, denied = false) => call(sdk, name, { brandId, ...args }, denied)
  const { id } = await human('save_record', fact)
  const [source] = (await invoke('get_brief', { task: draft.title })).facts
  assert.equal(source.ref, id + '@1')
  const change = () => human('save_record', { ...fact, id, baseVersion: 1, body: 'We roast on Monday.' })
  return { ...f, invoke, id, change, bookRefs: [source.ref] }
}

test('a cited proposal keeps exact sources across edits, corrections, approval and export', async (t) => {
  const { id, bookRefs, change, invoke, human, state, request, brandId, cookie } = await fixture(t)
  const args = { ...draft, bookRefs, requestId: 'chat' }
  const receipt = await invoke('submit_draft', args)
  const { reviewId, workId } = receipt
  assert.deepEqual(await invoke('submit_draft', args), receipt)
  const edited = await human('edit_review', {
    id: reviewId,
    version: receipt.version,
    body: 'Roasting this Friday.',
  })
  assert.deepEqual(edited.bookRefs, [{ id, version: 1 }])
  assert.deepEqual(edited.revisions[0].bookRefs, edited.bookRefs)
  await change()
  const handoff = await invoke('get_review_handoff', { id: reviewId })
  assert.deepEqual(handoff.bookRefs, bookRefs)
  assert.match(handoff.sourceIssue, /Book entry/)
  const decision = { id: reviewId, version: edited.version }
  await request(
    '/api/tools/decide_review',
    { brandId, requestId: 'stale', ...decision, decision: 'approved' },
    { cookie },
    409,
  )
  const sentBack = await human('decide_review', {
    ...decision,
    decision: 'changes_requested',
    comment: 'Check the latest roast day.',
  })
  const feedback = await invoke('get_proposal', { reviewId })
  assert.deepEqual(feedback.bookRefs, bookRefs)
  assert.match(feedback.sourceIssue, /Book entry/)
  const revision = {
    ...draft,
    reviewId,
    version: sentBack.version,
    body: 'Monday roast.',
    requestId: 'revised',
  }
  await invoke('submit_draft', revision, true)
  const refs = [id + '@2']
  const revised = await invoke('submit_draft', { ...revision, bookRefs: refs })
  const approval = await human('decide_review', {
    id: reviewId,
    version: revised.version,
    decision: 'approved',
  })
  assert.deepEqual(approval.bookRefs, [{ id, version: 2 }])
  assert.deepEqual(approval.revisions.at(-1).bookRefs, [{ id, version: 1 }])
  assert.deepEqual((await invoke('get_review', { id: reviewId })).bookRefs, refs)
  await human('archive_record', { id, baseVersion: 2 })
  const copy = await invoke('get_proposal', { reviewId })
  assert.deepEqual(copy.bookRefs, refs)
  assert.match(copy.sourceIssue, /Book entry/)
  assert.equal(copy.body, revision.body)
  assert.match((await invoke('get_review', { id: reviewId })).sourceIssue, /Book entry/)
  const [recovered] = (await invoke('list_my_briefs', { id: workId })).briefs
  assert.deepEqual(recovered.bookRefs, refs)
  assert.equal(recovered.output, revision.body)
  const data = await state()
  const zip = await exportBrand(data, async () => assert.fail('Unexpected file'))
  const restored = await importBrand(zip, 'new', async () => assert.fail('Unexpected file'))
  assert.deepEqual(restored.reviews[0].revisions[0].bookRefs, [{ id, version: 1 }])
  assert.deepEqual(restored.work[0].bookRefs, [{ id, version: 2 }])
  assert.deepEqual(restored.reviews[0].bookRefs, restored.work[0].bookRefs)
  data.reviews[0].revisions[0].bookRefs = [{ id, version: 99 }]
  await assert.rejects(
    exportBrand(data, async () => assert.fail()),
    /Invalid draft sources/,
  )
})

test('Brain accepts only current, distinct same-brand Book refs and rejects a conflicting source', async (t) => {
  const { invoke, bookRefs, human, state, request, other, cookie } = await fixture(t)
  const foreign = await request(
    '/api/tools/save_record',
    { brandId: other, ...fact, requestId: 'other' },
    { cookie },
  )
  const signal = await human('record_signal', { title: 'Unconfirmed', source: 'Rumor', body: 'Saturday.' })
  for (const refs of [
    [foreign.id + '@1'],
    [signal.id + '@1'],
    [...bookRefs, ...bookRefs],
    ['foo'],
    [bookRefs[0] + '0'],
    Array.from({ length: 13 }, (_, i) => 'ref-' + i + '@1'),
  ]) {
    await invoke('submit_draft', { ...draft, bookRefs: refs, requestId: crypto.randomUUID() }, true)
  }
  assert.equal((await state()).work.length, 0)
  await human('save_record', { ...fact, body: 'We roast Sunday.' })
  await invoke('submit_draft', { ...draft, bookRefs, requestId: 'conflict' }, true)
  assert.equal((await state()).reviews.length, 0)
})

test('queued brief revisions retain refs on omission and clear them only on explicit removal', async (t) => {
  const { human, invoke, id, bookRefs, state } = await fixture(t)
  const job = await human('queue_brief', { prompt: 'When do we roast?' })
  async function submit(refs?: string[]) {
    const [task] = (await invoke('list_briefs', { id: job.id })).result
    if (task.feedback) assert.deepEqual(task.bookRefs, bookRefs)
    const { version, generation } = await invoke('claim_brief', {
      id: job.id,
      version: task.version,
      requestId: crypto.randomUUID(),
    })
    const lease = { id: job.id, version, generation }
    await invoke(
      'update_brief',
      { ...lease, action: 'release', bookRefs, requestId: crypto.randomUUID() },
      true,
    )
    return invoke('update_brief', {
      ...lease,
      action: 'request_review',
      output: refs?.length === 0 ? 'Ask us for details.' : draft.body,
      bookRefs: refs,
      requestId: crypto.randomUUID(),
    })
  }
  for (const refs of [bookRefs, undefined]) {
    const { reviewId } = await submit(refs)
    const handoff = await invoke('get_review_handoff', { id: reviewId })
    assert.deepEqual(handoff.bookRefs, bookRefs)
    await human('decide_review', {
      id: reviewId,
      version: handoff.version,
      decision: 'changes_requested',
      comment: 'Please revise.',
    })
  }
  await submit([])
  const { work, reviews } = await state()
  assert.equal(work[0].bookRefs, undefined)
  assert.equal(reviews[0].bookRefs, undefined)
  assert.deepEqual(reviews[0].revisions.at(-1).bookRefs, [{ id, version: 1 }])
})

test('edits block new YOLO handoffs without obscuring the completed draft or existing receipts', async (t) => {
  const { human, invoke, change, bookRefs } = await fixture(t)
  await human('set_agent_autonomy', { version: 0, enabled: true })
  const { id, version, generation } = await invoke('start_brief', { title: draft.title, requestId: 'start' })
  const done = await invoke('update_brief', {
    id,
    version,
    generation,
    output: draft.body,
    bookRefs,
    action: 'complete',
    requestId: 'done',
  })
  const ref = { id, version: done.version }
  assert.deepEqual((await invoke('get_publish_handoff', ref)).bookRefs, bookRefs)
  await change()
  await invoke('get_publish_handoff', ref, true)
  const [copy] = (await invoke('list_my_briefs', { id })).briefs
  assert.equal(copy.output, draft.body)
  assert.match(copy.sourceIssue, /Book entry/)
  await invoke('record_publication', {
    ...ref,
    destination: 'Test',
    providerId: 'fixture-post',
    status: 'published',
    providerTime: new Date().toISOString(),
    requestId: 'receipt',
  })
  const reported = await invoke('get_publish_handoff', ref)
  assert.equal(reported.ready, false)
  assert.equal(reported.publication.providerId, 'fixture-post')
})
