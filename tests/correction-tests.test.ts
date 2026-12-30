import assert from 'node:assert/strict'
import test from 'node:test'
import {
  checkCopy,
  correctionStats,
  correctionTests,
  draftChannel,
  rejectedCopy,
} from '../src/domain/correctionTests'
import { empty } from '../src/domain/empty'
import type { Actor, Args, Review } from '../src/domain/types'
import { exportBrand, importBrand } from '../src/server/archive'
import { agentTools, context, tools } from '../src/server/catalog'
import { setup } from './cloudMcpFixture'

const owner: Actor = { id: 'owner', name: 'Owner', role: 'owner', kind: 'person' }
const editor: Actor = { id: 'editor', name: 'Editor', role: 'editor', kind: 'person' }
const agent: Actor = { id: 'writer', name: 'Writer', role: 'editor', kind: 'agent' }
const body = 'Enjoy an elevated experience with [coffee]+.'
const example = 'Taste apricot and honey.'
const phrase = 'elevated experience'
function scenario() {
  const brand = empty('Fieldwork')
  const ctx = context(brand, owner, [owner, editor])
  ctx.now = '2026-12-01T00:00:00.000Z'
  const run = (name: string, args: Args, actor = owner) => tools[name].run({ ...ctx, actor }, args)
  const draft = (text = body, author = agent): Review =>
    run('request_review', { title: 'Announcement', body: text }, author)
  const decide = (r: Review, decision = 'approved', comment?: string) =>
    run('decide_review', { id: r.id, version: r.version, decision, comment })
  const source = draft()
  run('edit_review', { id: source.id, version: source.version, body: example })
  decide(source, 'approved', 'Private comment')
  ctx.now = '2026-12-02T00:00:00.000Z'
  const args = { reviewId: source.id, reviewVersion: source.version, scope: 'brain', phrase, example }
  const save = (changes: Args = {}, actor = owner) =>
    run('save_correction_test', { ...args, ...changes }, actor)
  return { brand, ctx, run, draft, decide, source, save }
}

test('only a reviewer can save and remove a genuine current correction. Private examples never become agent guidance', async () => {
  const { brand, run, draft, decide, source, save } = scenario()
  assert.equal(rejectedCopy(source), body)
  assert.equal(agentTools.save_correction_test, undefined)
  assert.equal(agentTools.remove_correction_test, undefined)
  for (const actor of [agent, { ...editor, role: 'viewer' as const }])
    assert.throws(() => save({}, actor), { status: 403 })
  assert.throws(() => save({ reviewVersion: source.version - 1 }), { status: 409 })
  const untouched = draft()
  decide(untouched)
  assert.throws(() => save({ reviewId: untouched.id, reviewVersion: untouched.version }), { status: 409 })
  for (const input of [
    { phrase: 'Private comment' },
    { phrase: 'fresh' },
    { scope: 'unsupported' },
    { phrase: ' ' },
    { example: body },
    { example: ' '.repeat(500) },
  ])
    assert.throws(() => save(input), { status: 400 })
  const { id } = save({ example: 'A private tasting example' })
  assert.throws(() => save({ phrase: 'ELEVATED  Experience', scope: 'brand' }), { status: 409 })
  assert.deepEqual(brand.entries, [])
  for (const result of [
    run('get_brief', { task: 'Coffee' }, agent),
    run('get_context', {}, agent),
    run('get_activity', {}, agent),
  ])
    assert.doesNotMatch(JSON.stringify(result), /private tasting example/i)
  const restored = await importBrand(
    await exportBrand(brand, async () => new Uint8Array()),
    'copy',
    async () => {},
  )
  assert.deepEqual(correctionTests(restored), correctionTests(brand))
  assert.throws(() => run('remove_correction_test', { id }, agent), { status: 403 })
  run('remove_correction_test', { id })
  assert.throws(() => run('remove_correction_test', { id }), { status: 409 })
  assert.deepEqual(correctionTests(brand), [])
})

test('a phrase is captured from the requested revision, never the approved replacement or reviewer feedback', () => {
  const { brand, run, draft, decide, save } = scenario()
  const first = draft('Café [coffee]+')
  decide(first, 'changes_requested', 'Skip [coffee]+')
  const old = { reviewId: first.id, reviewVersion: first.version, phrase: '[coffee]+' }
  run('request_review', { id: first.id, version: first.version, title: first.title, body: example }, agent)
  decide(first)
  assert.equal(rejectedCopy(first), 'Café [coffee]+')
  assert.throws(() => save(old), { status: 409 })
  save({ ...old, reviewVersion: first.version, scope: 'linkedin' })
  save({ ...old, reviewVersion: first.version, scope: 'brand', phrase: 'Café' })
  const tests = correctionTests(brand)
  assert.equal(checkCopy(tests, 'threads', 'Cafe\u0301! [coffee]+').length, 1)
  assert.equal(checkCopy(tests, 'linkedin', 'CAFÉ, [coffee]+').length, 2)
  assert.equal(checkCopy(tests, 'linkedin', 'CAFÉS, coffee').length, 0)
  assert.equal(checkCopy(tests, 'brain', '[coffee]+').length, 0)
})

test('approval rates and repeat counts use the initial draft, skip partial decisions, and separate agents and channels', () => {
  const { brand, ctx, run, draft, decide, save } = scenario()
  draft() // sent before the test
  ctx.now = '2026-12-03T00:00:00.000Z'
  const { id } = save({ scope: 'brand' })
  ctx.now = '2026-12-04T00:00:00.000Z'
  const unchanged = draft('A new roast')
  decide(unchanged)
  const repeated = draft('ELEVATED\n  experience')
  run('edit_review', { id: repeated.id, version: 1, body: example })
  decide(repeated)
  const rejected = draft()
  decide(rejected, 'changes_requested', 'Try again')
  run(
    'request_review',
    { id: rejected.id, version: rejected.version, title: rejected.title, body: example },
    agent,
  )
  decide(rejected)
  const other = draft(body, { ...agent, id: 'writer-2' })
  decide(other, 'declined', 'Needs work')
  const social = draft()
  social.social = { platform: 'linkedin' }
  const simulated = draft()
  simulated.workId = 'demo'
  brand.work.push({ id: 'demo', version: 1, status: 'open', title: 'Demo', search: { simulated: true } })
  assert.equal(draftChannel(simulated, brand.work[0]), undefined)
  assert.equal(draftChannel(simulated, { ...brand.work[0], search: { simulated: false } }), 'search')
  run('set_review_policy', { version: 0, approvals: 'all', approver: 'editor' })
  const partial = draft()
  decide(partial)
  assert.equal(partial.status, 'waiting')
  // A test may warn but never changes approval behavior.
  const { groups, hits } = correctionStats(brand)
  assert.equal(hits.get(id), 5)
  assert.deepEqual(
    groups.map((g) => [g.agent.id, g.channel, g.checked, g.repeated, g.decided, g.firstPass]),
    [
      ['writer', 'brain', 4, 3, 3, 1],
      ['writer-2', 'brain', 1, 1, 1, 0],
      ['writer', 'linkedin', 1, 1, 0, 0],
    ],
  )
})

test('hosted test writes persist once, preserve receipts and stay outside bearer credentials', async (t) => {
  const { brandId, human, state, tool, issue } = await setup(t)
  const source = await human('request_review', { title: 'Draft', body })
  await human('decide_review', {
    id: source.id,
    version: source.version,
    decision: 'changes_requested',
    comment: 'Please revise',
  })
  const args = {
    reviewId: source.id,
    reviewVersion: source.version + 1,
    scope: 'brain',
    phrase,
    example,
    requestId: 'test-request',
  }
  const saved = await human('save_correction_test', args)
  assert.deepEqual(await human('save_correction_test', args), saved)
  assert.equal(correctionTests(await state()).length, 1)
  const { token } = await issue({ independent: true })
  await tool(token, 'save_correction_test', { ...args, brandId }, 404)
  await tool(token, 'remove_correction_test', { brandId, id: saved.id }, 404)
  await human('remove_correction_test', { id: saved.id })
  assert.deepEqual(correctionTests(await state()), [])
})
