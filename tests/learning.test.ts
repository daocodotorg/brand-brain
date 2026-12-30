import test from 'node:test'
import assert from 'node:assert/strict'
import { empty } from '../src/domain/empty'
import { corrections, resultGroups } from '../src/domain/learning'
import { citedMeasurements } from '../src/domain/outcomes'
import type { Actor, Args, Review } from '../src/domain/types'
import { agentTools, context, tools } from '../src/server/catalog'
import { exportBrand, importBrand } from '../src/server/archive'
import { setup, call } from './cloudMcpFixture'

// Portable archives can include review records from another edition.
function historicalReview(
  ctx: ReturnType<typeof context>,
  data: { body: string; platform: 'linkedin'; sourceId?: string; sourceVersion?: number },
) {
  const review = tools.request_review.run(ctx, { title: 'Archived caption', body: data.body })
  review.social = {
    platform: data.platform,
    ...(data.sourceId && { source: { id: data.sourceId, version: data.sourceVersion } }),
  }
  return review
}
const owner: Actor = { kind: 'person', role: 'owner', name: 'Owner', id: 'owner' }
const editor: Actor = { kind: 'person', role: 'editor', name: 'Editor', id: 'editor' }
const agent: Actor = { kind: 'agent', role: 'editor', name: 'Writer', id: 'writer' }
const guideline = {
  title: 'Lead with the audience',
  body: 'Start with a customer question.',
  reason: 'Reviewers prefer a direct opener.',
}
function scenario() {
  const brand = empty('Harbor')
  const ctx = context(brand, owner, [owner, editor])
  ctx.now = '2026-11-01T12:00:00.000Z'
  const run = (name: string, args: Args, actor = owner) => tools[name].run({ ...ctx, actor }, args)
  const decide = (r: Review | Args, decision = 'approved', comment?: string) =>
    run('decide_review', { id: r.id, version: r.version, decision, comment })
  const brief = (task: string, extra: Args = {}) => run('get_brief', { task, ...extra }, agent)
  const draft = run('request_review', { title: 'Harbor update', body: 'PRIVATE original' }, agent)
  run('edit_review', { id: draft.id, version: 1, body: 'PRIVATE edited' })
  decide(draft, 'approved', 'PRIVATE reason')
  const learning = { kind: 'correction', scope: 'linkedin', review: { id: draft.id, version: draft.version } }
  return {
    brand,
    ctx,
    run,
    decide,
    brief,
    draft,
    propose: () => run('propose_learning', { ...guideline, learning }),
    learning,
  }
}

test('feedback stays on its draft until a separately approved, scoped rule reaches fresh agents', async () => {
  const { brand, ctx, run, decide, brief, propose, learning } = scenario()
  assert.equal(corrections(brand).length, 1)
  assert.equal(agentTools.propose_learning, undefined)
  for (const actor of [agent, { ...editor, role: 'viewer' as const }])
    assert.throws(() => run('propose_learning', { ...guideline, learning }, actor), { status: 403 })
  assert.throws(
    () =>
      run('propose_learning', {
        ...guideline,
        learning: { ...learning, review: { id: 'other', version: 3 } },
      }),
    { status: 409 },
  )
  assert.equal(brief('LinkedIn').rules.length, 0)
  const before = ctx.now
  ctx.now = '2026-11-02T12:00:00.000Z'
  const pending = propose()
  assert.equal(pending.status, 'waiting')
  assert.throws(propose, { status: 409 })
  assert.equal(brief('LinkedIn').rules.length, 0)
  decide(pending, 'changes_requested', 'More specific.')
  const revised = brand.reviews.at(-1)!
  assert.throws(
    () =>
      run(
        'request_review',
        { ...guideline, record: revised.record, id: revised.id, version: revised.version },
        agent,
      ),
    { status: 403 },
  )
  const newVersion = run('propose_learning', {
    ...guideline,
    learning,
    id: revised.id,
    version: revised.version,
  })
  decide(newVersion)
  const active = brief('LinkedIn post')
  assert.equal(active.rules[0].text, guideline.body)
  assert.equal(active.rules[0].scope, 'linkedin')
  assert.doesNotMatch(JSON.stringify(active), /PRIVATE|Reviewers prefer/)
  assert.equal(brief('Email about LinkedIn', { channel: 'email' }).rules.length, 0)
  assert.equal(brief('caption').rules.length, 0)
  assert.equal(brief('caption', { channel: 'linkedin' }).rules.length, 1)
  assert.equal(brief('LinkedIn', { knownAt: before }).rules.length, 0)
  const id = active.rules[0].id
  run('save_record', {
    id,
    baseVersion: 1,
    title: guideline.title,
    body: 'Ask one question.',
    section: 'guidelines',
  })
  assert.equal(brief('LinkedIn').rules[0].text, 'Ask one question.')
  assert.equal(brief('Email').rules.length, 0)
  const restored = await importBrand(
    await exportBrand(brand, async () => new Uint8Array()),
    'new',
    async () => {},
  )
  assert.equal(restored.entries[0].scope, 'linkedin')
  assert.equal(restored.reviews.at(-1)?.learning?.scope, 'linkedin')
  run('archive_record', { id, baseVersion: 2 })
  assert.equal(brief('LinkedIn').rules.length, 0)
})

test('agent iterations and an approval compliment do not count as a correction', () => {
  const { brand, run, decide } = scenario()
  const draft = run('request_review', { title: 'Opening', body: 'First attempt' }, agent)
  run(
    'request_review',
    { id: draft.id, version: draft.version, title: draft.title, body: 'Second attempt' },
    agent,
  )
  decide(draft, 'approved', 'Great work!')
  assert.equal(
    corrections(brand).some((r) => r.id === draft.id),
    false,
  )
})

test('a requested change can be superseded before its guideline is approved, and reviewer quorums hold', () => {
  const { brand, run, decide, brief, propose } = scenario()
  run('set_review_policy', { version: 0, approvals: 'all', default: 'activity' })
  const proposal = propose()
  decide(proposal)
  assert.equal(brief('LinkedIn').rules.length, 0)
  run('decide_review', { ...proposal, decision: 'approved' }, editor)
  assert.equal(brief('LinkedIn').rules.length, 1)
  const proposedEdit = run(
    'request_review',
    {
      title: 'New opening',
      body: 'Adapt to the audience',
      record: {
        id: brand.entries[0].id,
        baseVersion: 1,
        section: 'guidelines',
        title: guideline.title,
        body: 'Lead with a link.',
      },
    },
    agent,
  )
  assert.equal(proposedEdit.status, 'waiting')
  assert.equal(brief('LinkedIn').rules[0].text, guideline.body)
  const r = run('request_review', { title: 'Email intro', body: 'Old text' }, agent)
  decide(r, 'changes_requested', 'Skip the greeting')
  const pending = run('propose_learning', {
    ...guideline,
    learning: { kind: 'correction', scope: 'brand', review: { id: r.id, version: r.version } },
  })
  run('request_review', { id: r.id, version: r.version, title: r.title, body: 'Edited' }, agent)
  assert.throws(() => decide(pending), { status: 409 })
  assert.equal(brand.entries.length, 1)
})

function measured() {
  const s = scenario()
  const { ctx, brand, run, decide } = s
  const observations = Array.from({ length: 4 }, (_, i) => {
    const r = run('request_review', { title: 'Archived draft', body: 'Book a visit ' + i })
    decide(r)
    r.social = { platform: 'linkedin' }
    return {
      reviewId: r.id,
      reviewVersion: r.version,
      channel: 'linkedin',
      audience: 'Founders',
      publicationId: 'post-' + i,
      publishedAt: '2026-11-02',
      metric: 'bookings',
      count: 10 + i,
      denominator: 500,
      source: 'Report ' + i,
      windowStart: '2026-11-02',
      windowEnd: '2026-11-08',
      baselineCount: 6,
      baselineDenominator: 500,
      baselineStart: '2026-10-25',
      baselineEnd: '2026-10-31',
    }
  })
  ctx.now = '2026-11-10T12:00:00.000Z'
  const record = (i: number, extra: Args = {}) => run('record_result', { ...observations[i], ...extra })
  const groups = () => resultGroups(brand, ctx.now)
  return { ...s, record, groups }
}

test('only comparable, distinct publications support a guideline and corrections pause it without rewriting history', async () => {
  const { ctx, brand, run, record, groups, brief, decide } = measured()
  record(0)
  record(0)
  record(1)
  assert.equal(groups()[0].candidate, undefined)
  record(2, { audience: 'Customers' })
  assert.equal(groups().length, 2)
  record(2, { baseVersion: 1, count: 3 })
  assert.equal(groups()[0].candidate, undefined)
  record(2, { baseVersion: 2 })
  const learning = groups()[0].candidate!
  assert.ok(learning.kind === 'results')
  assert.equal(learning.scope, 'linkedin')
  assert.throws(() => run('propose_learning', { ...guideline, learning: { ...learning, scope: 'brand' } }))
  const pending = run('propose_learning', { ...guideline, learning })
  assert.equal(brief('LinkedIn').rules.length, 0)
  decide(pending)
  const then = ctx.now
  assert.equal(brief('LinkedIn').rules.length, 1)
  assert.equal(brief('LinkedIn', { at: '2027-03-10' }).rules.length, 0)
  const restored = await importBrand(
    await exportBrand(brand, async () => new Uint8Array()),
    'new',
    async () => {},
  )
  assert.equal(tools.get_brief.run({ ...ctx, brand: restored }, { task: 'LinkedIn' }).rules.length, 0)
  ctx.now = '2026-11-11T12:00:00.000Z'
  record(0, { baseVersion: 1, count: 1 })
  const cited = citedMeasurements(brand, learning.results, ctx.now)
  assert.equal(cited.find((row) => row.m.publicationId === 'post-0')?.m.count, 10)
  assert.equal(brief('LinkedIn').rules.length, 0)
  assert.equal(brief('LinkedIn', { knownAt: then }).rules.length, 1)
  assert.equal(groups()[0].candidate, undefined)
})

test('new counterevidence flags the active guideline for review without overwriting it', () => {
  const { record, groups, decide, run, brief } = measured()
  record(0)
  record(1)
  record(2)
  decide(run('propose_learning', { ...guideline, learning: groups()[0].candidate }))
  const rule = brief('LinkedIn').rules[0]
  assert.deepEqual(groups()[0].revisit, [])
  record(3, { count: 1 })
  assert.equal(groups()[0].revisit[0].id, rule.id)
  assert.equal(groups()[0].candidate, undefined)
  assert.equal(brief('LinkedIn').rules[0].ref, rule.ref)
  record(3, { baseVersion: 1, count: 12 })
  assert.deepEqual(groups()[0].revisit, [])
})

test('unknown audiences do not establish a comparable audience', () => {
  const { record, groups } = measured()
  for (const i of [0, 1, 2]) record(i, { audience: undefined })
  assert.equal(groups()[0].candidate, undefined)
})

test('pending recommendations are rechecked against current measurements', () => {
  const { record, groups, decide, run } = measured()
  record(0)
  record(1)
  record(2)
  const pending = run('propose_learning', { ...guideline, learning: groups()[0].candidate })
  record(1, { baseVersion: 1, count: 0 })
  assert.throws(() => decide(pending), { status: 409 })
})

test('brief readiness, module citations, historical replay and approval respect effective Book revisions', () => {
  const { ctx, brand, run, decide, brief } = scenario()
  const ref = { section: 'library', title: 'Price', body: 'Price is unknown. Ask finance.' }
  run('save_record', ref)
  assert.equal(brief('price').status, 'gap')
  const price = { section: 'profile', title: 'Monthly price', body: '$49' }
  const { id } = run('save_record', price)
  historicalReview(ctx, {
    platform: 'linkedin',
    body: 'Just $49',
    sourceId: id,
    sourceVersion: 1,
  })
  const post = brand.reviews.at(-1)!
  const prior = ctx.now
  ctx.now = '2026-11-03T12:00:00.000Z'
  run('save_record', { ...price, id, baseVersion: 1, body: '$59' })
  run('set_record_lock', { id, baseVersion: 2, locked: true })
  assert.throws(() => decide(post), { status: 409 })
  const past = brief('price', { at: prior, knownAt: prior })
  assert.equal(past.facts[0].latestVersion, 1)
  assert.equal(past.facts[0].locked, undefined)
  run('save_record', { ...price, body: '$79' })
  assert.equal(brief('price').status, 'conflict')
})

test('hosted MCP learns only the approved guideline, without the source text or reviewer notes', async (t) => {
  const { human, brandId, issue, client } = await setup(t)
  const reader = await client((await issue()).token)
  const read = (channel: string) => call(reader, 'get_brief', { brandId, task: 'Draft an opening', channel })
  const draft = await human('request_review', { title: 'Copy', body: 'Private opening' })
  const reviewed = await human('decide_review', {
    id: draft.id,
    version: draft.version,
    decision: 'changes_requested',
    comment: 'Private comment',
  })
  const proposal = await human('propose_learning', {
    ...guideline,
    learning: { kind: 'correction', scope: 'email', review: { id: draft.id, version: reviewed.version } },
  })
  assert.equal((await read('email')).rules.length, 0)
  await human('decide_review', { id: proposal.id, version: proposal.version, decision: 'approved' })
  const applied = await read('email')
  assert.equal(applied.rules[0].text, guideline.body)
  assert.doesNotMatch(JSON.stringify(applied), /Private|Reviewers prefer/)
  assert.equal((await read('linkedin')).rules.length, 0)
})
