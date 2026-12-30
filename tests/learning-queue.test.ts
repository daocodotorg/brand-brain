import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '../src/domain/empty'
import { corrections } from '../src/domain/learning'
import { learningConfirmation } from '../src/domain/learningSetup'
import { learningMode, learningQueue } from '../src/domain/learningQueue'
import type { Actor, Args } from '../src/domain/types'
import { agentTools, context, tools } from '../src/server/catalog'
import { call, origin, setup } from './cloudMcpFixture'
import { exportBrand, importBrand } from '../src/server/archive'
const owner: Actor = { kind: 'person', id: 'owner', name: 'Owner', role: 'owner' }
const worker: Actor = { kind: 'agent', id: 'writer', name: 'Writer', role: 'editor' }
const instruction = {
  action: 'propose',
  title: 'Opening line',
  body: 'Ask a direct question.',
  reason: 'Reviewers removed hype.',
}
const config = { mode: 'review', corrections: true, results: true, includeCurrent: true, version: 0 }
function scenario() {
  const brand = empty('Harbor')
  brand.agents = [worker]
  const ctx = context(brand, owner, [owner])
  ctx.now = '2026-12-01T00:00:00.000Z'
  const run = (name: string, args: Args = {}, actor = owner) =>
    tools[name].run({ ...ctx, actor }, { requestId: crypto.randomUUID(), ...args })
  const draft = run('request_review', { title: 'Archived draft', body: 'Unlock our potential' })
  run('edit_review', { id: draft.id, version: draft.version, body: 'Ready to get started?' })
  run('decide_review', { id: draft.id, version: draft.version, decision: 'approved' })
  draft.social = { platform: 'linkedin' }
  const configure = (options: Args = {}) =>
    run('configure_learning', {
      ...config,
      agentId: worker.id,
      version: brand.learningAutomation?.version ?? 0,
      ...options,
    })
  const list = () => run('list_learning_tasks', {}, worker)
  const claim = () => run('claim_learning_task', { id: draft.id, version: list().version }, worker)
  const finish = (claimId: string, args: Args = {}) =>
    run('update_learning_task', { ...instruction, claimId, ...args }, worker)
  return { brand, ctx, run, draft, configure, list, claim, finish }
}

test('Observe keeps evidence and source choices but cancels pickup even if the agent disconnects', () => {
  const { brand, ctx, run, configure, claim, finish, list } = scenario()
  assert.equal(learningMode(brand.learningAutomation), 'observe')
  assert.deepEqual(run('configure_learning', { version: 0, mode: 'observe' }), {
    mode: 'observe',
    version: 0,
  })
  configure({ mode: 'suggest', results: false })
  assert.equal(list().mode, 'suggest')
  const active = claim()
  brand.agents = []
  run('set_review_policy', { version: 0, default: 'blocked' })
  run('configure_learning', { version: 1, mode: 'observe' })
  assert.equal(learningMode(brand.learningAutomation), 'observe')
  assert.equal(brand.learningAutomation?.active, undefined)
  assert.equal(brand.learningAutomation?.agentId, worker.id)
  assert.equal(brand.learningAutomation?.results, false)
  assert.throws(() => finish(active.claimId), { status: 403 })
  const draft = run('request_review', { title: 'Opening', body: 'Our amazing deal' })
  run('decide_review', {
    id: draft.id,
    version: draft.version,
    decision: 'changes_requested',
    comment: 'Keep it specific.',
  })
  assert.equal(corrections(brand).length, 2)
  assert.deepEqual(learningQueue(brand, ctx.now), [])
  assert.equal(brand.entries.length, 0)
})

test('Suggest always waits for a reviewer even when the Book permits automatic changes', () => {
  const { brand, run, configure, claim, finish } = scenario()
  run('set_review_policy', { version: 0, default: 'activity' })
  configure({ mode: 'suggest' })
  assert.equal(finish(claim().claimId).status, 'waiting')
  assert.equal(brand.entries.length, 0)
})

test('only an owner can opt in, pause, reassign or expose existing evidence', async () => {
  const { run, ctx, configure, list, claim, finish, brand } = scenario()
  assert.equal(agentTools.configure_learning, undefined)
  assert.throws(() => list(), { status: 403 })
  assert.throws(() => run('configure_learning', config, { ...owner, role: 'editor' }), { status: 403 })
  assert.throws(() => configure({ agentId: 'missing' }), { status: 409 })
  ctx.now = '2026-12-02T00:00:00.000Z'
  configure({ includeCurrent: false })
  assert.equal(list().pending, 0)
  configure({ corrections: false })
  assert.equal(list().pending, 0)
  configure()
  assert.equal(list().pending, 1)
  assert.doesNotMatch(JSON.stringify(list()), /Unlock|Ready/)
  const lease = claim()
  assert.throws(claim, { status: 409 })
  assert.equal(list().tasks.length, 0)
  assert.throws(() => run('list_learning_tasks', {}, { ...worker, id: 'other' }), { status: 403 })
  ctx.reviewers = []
  assert.throws(() => finish(lease.claimId), { status: 403 })
  ctx.reviewers = [owner]
  configure({ mode: 'paused' })
  assert.throws(() => finish(lease.claimId), { status: 403 })
  configure()
  assert.throws(() => finish(lease.claimId), { status: 409 })
  const second = claim()
  ctx.now = '2026-12-02T00:31:00.000Z'
  assert.throws(() => finish(second.claimId), { status: 409 })
  const third = claim()
  finish(third.claimId, { action: 'skip', reason: 'Too specific.' })
  assert.equal(list().pending, 0)
  const copy = await importBrand(
    await exportBrand(brand, async () => new Uint8Array()),
    'copy',
    async () => {},
  )
  assert.equal(copy.learningAutomation, undefined)
})

test('automatic application requires both owner choice and an eligible Book policy and is reversible', () => {
  const { brand, run, configure, claim, finish, list } = scenario()
  run('set_review_policy', { version: 0, default: 'activity' })
  configure({ mode: 'adapt' })
  const result = finish(claim().claimId, { scope: 'brand', section: 'profile' })
  assert.equal(result.status, 'applied')
  assert.equal(brand.reviews.at(-1)?.id, result.reviewId)
  assert.equal(brand.entries[0].scope, 'linkedin')
  assert.equal(brand.entries[0].section, 'guidelines')
  assert.equal(run('get_brief', { task: 'LinkedIn' }, worker).rules[0].text, instruction.body)
  assert.equal(list().pending, 0)
  run('archive_record', { id: brand.entries[0].id, baseVersion: 1 })
  assert.equal(run('get_brief', { task: 'LinkedIn' }, worker).rules.length, 0)
  run('restore_record', { id: brand.entries[0].id, baseVersion: 2, version: 1 })
  assert.equal(brand.entries[0].version, 3)
  assert.equal(brand.entries[0].revisions?.at(-1)?.restoredFrom, 1)
  assert.equal(run('get_brief', { task: 'LinkedIn' }, worker).rules[0].text, instruction.body)
})

test('Adapt still requires review for brand-wide guidance and existing guideline titles', () => {
  const { brand, run, configure, claim, finish, list } = scenario()
  run('set_review_policy', { version: 0, default: 'activity' })
  configure({ mode: 'adapt' })
  const general = run('request_review', { title: 'New introduction', body: 'Welcome to our brand.' })
  run('decide_review', {
    id: general.id,
    version: general.version,
    decision: 'changes_requested',
    comment: 'Open with a question.',
  })
  const whole = run('claim_learning_task', { id: general.id, version: list().version }, worker)
  assert.equal(whole.scope, 'brand')
  assert.equal(finish(whole.claimId).status, 'waiting')
  run('save_record', { section: 'guidelines', title: instruction.title, body: 'Keep it short.' })
  assert.equal(finish(claim().claimId).status, 'waiting')
  assert.equal(brand.entries.length, 1)
  assert.equal(brand.entries[0].body, 'Keep it short.')
})

test('agent responses respect review settings, revisions and stale claims', () => {
  const { brand, run, configure, claim, finish, list } = scenario()
  configure({ mode: 'adapt' })
  const stale = claim()
  run('set_review_policy', { version: 0, default: 'notify', approvals: 'all' })
  assert.throws(() => finish(stale.claimId), { status: 409 })
  const r = finish(claim().claimId)
  assert.equal(r.status, 'waiting')
  run('decide_review', { id: r.reviewId, version: 1, decision: 'changes_requested', comment: 'Shorter.' })
  const revision = claim()
  assert.equal(revision.evidence.revision.feedback, 'Shorter.')
  const revised = finish(revision.claimId, { body: 'Ask a question.' })
  assert.equal(revised.reviewId, r.reviewId)
  assert.equal(list().pending, 0)
  assert.equal(brand.entries.length, 0)
  const review = brand.reviews.at(-1)!
  run('decide_review', { id: review.id, version: review.version, decision: 'approved' })
  assert.equal(brand.entries[0].body, 'Ask a question.')
})

test('the MCP watcher picks up only assigned feedback, then a fresh agent recalls approved guidance', async (t) => {
  const { issue, human, client, brandId, f, state } = await setup(t)
  const assigned = await issue({ independent: true })
  const peer = await issue({ independent: true, name: 'Peer' })
  const reader = await client(peer.token, true)
  const agentId = (await state()).agents.find((a) => a.name === 'Reader')!.id
  await human('configure_learning', { ...config, agentId })
  const draft = await human('request_review', { title: 'Private', body: 'This is private copy' })
  await human('decide_review', {
    id: draft.id,
    version: draft.version,
    decision: 'changes_requested',
    comment: 'Avoid hype.',
  })
  await call(reader, 'list_learning_tasks', { brandId }, true)
  const { run } = await import(new URL('../scripts/brain.mjs', import.meta.url).href)
  const cli = () =>
    run(
      [
        'watch-learning',
        brandId,
        '--once',
        '--',
        process.execPath,
        '-e',
        `
 const job=JSON.parse(require('node:fs').readFileSync(0,'utf8'))
 if(process.env.BRAIN_TOKEN||job.claimId||job.evidence.draft.feedback!=='Avoid hype.')process.exit(1)
 console.log(JSON.stringify(${JSON.stringify(instruction)}))`,
      ],
      { BRAIN_TOKEN: assigned.token, BRAIN_URL: origin },
      (url: URL, init: RequestInit) => f.app.fetch(new Request(url, init)),
    )
  const receipt = JSON.parse(await cli())
  assert.equal(receipt.status, 'waiting')
  assert.equal(JSON.parse(await cli()).status, 'idle')
  assert.equal((await state()).entries.length, 0)
  await human('decide_review', { id: receipt.reviewId, version: 1, decision: 'approved' })
  const fresh = await call(reader, 'get_brief', { brandId, task: 'Write an email' })
  assert.equal(fresh.rules[0].text, instruction.body)
  assert.doesNotMatch(JSON.stringify(fresh), /private copy|Avoid hype|Reviewers removed/)
})

test('measured tasks exclude report identifiers and recheck evidence on delivery', () => {
  const { ctx, brand, run, configure, list, finish } = scenario()
  configure({ corrections: false })
  const inputs = Array.from({ length: 4 }, (_, i) => {
    const post = run('request_review', { title: 'Archived draft', body: 'Join our studio ' + i })
    run('decide_review', { id: post.id, version: post.version, decision: 'approved' })
    post.social = { platform: 'linkedin' }
    return {
      reviewId: post.id,
      reviewVersion: post.version,
      channel: 'linkedin',
      audience: 'Founders',
      publicationId: 'private-post-' + i,
      publishedAt: '2026-12-02',
      metric: 'bookings',
      count: 10 + i,
      denominator: 500,
      source: 'private-report-' + i,
      windowStart: '2026-12-02',
      windowEnd: '2026-12-08',
      baselineCount: 6,
      baselineDenominator: 500,
      baselineStart: '2026-11-25',
      baselineEnd: '2026-12-01',
    }
  })
  ctx.now = '2026-12-10T00:00:00.000Z'
  for (const row of inputs.slice(0, 3)) run('record_result', row)
  const pick = () =>
    run(
      'claim_learning_task',
      { id: list().tasks.find((j: Args) => j.kind === 'results').id, version: list().version },
      worker,
    )
  const first = pick()
  assert.equal(first.evidence.measurements.length, 3)
  assert.doesNotMatch(JSON.stringify(first), /private-|Join our studio/)
  run('record_result', { ...inputs[0], baseVersion: 1, count: 0 })
  assert.throws(() => finish(first.claimId), { status: 409 })
  assert.equal(list().pending, 0)
  run('record_result', { ...inputs[0], baseVersion: 2 })
  run('set_review_policy', { version: 0, default: 'notify' })
  configure({ mode: 'adapt' })
  const second = pick()
  assert.match(second.evidence.measurements[0].approvedExcerpt, /Join our studio/)
  assert.equal(finish(second.claimId).status, 'applied')
  assert.equal(brand.entries.at(-1)?.basis?.length, 3)
  run('record_result', inputs[3])
  assert.equal(
    list().tasks.some((j: Args) => j.kind === 'results'),
    false,
  )
  assert.equal(run('get_brief', { task: 'LinkedIn' }, worker).rules.length, 1)
  run('record_result', { ...inputs[0], baseVersion: 3, count: 0 })
  assert.equal(run('get_brief', { task: 'LinkedIn' }, worker).rules.length, 0)
})

test('MCP onboarding is read-only, owner-bound and isolated from other connections', async (t) => {
  const { issue, client, human, state, brandId, tool } = await setup(t)
  const limited = await issue({ briefs: true, outcomes: true })
  const reader = await client(limited.token, true)
  assert.doesNotMatch(reader.getInstructions()!, /get_learning_setup/)
  await tool(limited.token, 'get_learning_setup', { brandId }, 403)
  const connection = await issue({ independent: true })
  const sdk = await client(connection.token)
  const search = await call(sdk, 'search_tools', { brandId, query: 'set up brand learning automation' })
  assert.equal(search.tools[0].name, 'get_learning_setup')
  const get = (mode?: string) => call(sdk, 'get_learning_setup', { brandId, mode })
  assert.equal((await get()).status, 'observing')
  const proposed = await get('adapt')
  assert.equal(proposed.status, 'needs_confirmation')
  assert.equal(proposed.task, undefined)
  assert.equal((await state()).learningAutomation, undefined)
  const query = new URL(proposed.confirmationUrl).hash.split('?')[1]
  const actor = { ...owner, id: new URLSearchParams(query).get('owner')! }
  const brand = await state()
  assert.equal(learningConfirmation(brand, actor, query).agent.id, connection.id)
  assert.throws(() => learningConfirmation(brand, owner, query), { status: 403 })
  assert.throws(() => learningConfirmation(brand, { ...actor, role: 'editor' }, query), { status: 403 })
  assert.throws(() => learningConfirmation(brand, actor, query + '&setup=suggest'))
  assert.throws(() => learningConfirmation({ ...brand, agents: [] }, actor, query))
  await call(sdk, 'list_learning_tasks', { brandId }, true)
  await human('set_review_policy', { version: 0, default: 'activity' })
  const before = await state()
  assert.throws(() => learningConfirmation(before, actor, query))
  const agentId = connection.id
  await human('configure_learning', { ...config, mode: 'suggest', agentId })
  assert.equal((await get()).status, 'assigned')
  assert.equal((await get('suggest')).status, 'needs_confirmation')
  const peer = await client((await issue({ independent: true })).token, true)
  const other = await call(peer, 'get_learning_setup', { brandId, mode: 'adapt' })
  assert.equal(other.status, 'assigned_elsewhere')
  assert.equal(other.confirmationUrl, undefined)
  assert.equal(other.task, undefined)
  await human('set_review_policy', { version: 1, default: 'blocked' })
  assert.equal((await get()).status, 'blocked')
  assert.equal((await get('observe')).status, 'needs_confirmation')
})

test('onboarding consent cannot overwrite an assignment or follow a policy change', () => {
  const { run, brand, configure } = scenario()
  const choice = { ...config, mode: 'adapt', agentId: worker.id, hourlyRequested: true, policyVersion: 0 }
  run('set_review_policy', { version: 0, default: 'activity' })
  assert.throws(() => run('configure_learning', choice), { status: 409 })
  assert.equal(brand.learningAutomation, undefined)
  configure({ mode: 'suggest' })
  assert.throws(() => run('configure_learning', { ...choice, policyVersion: 1 }), { status: 409 })
  assert.equal(learningMode(brand.learningAutomation), 'suggest')
})

test('hosted claim receipts are bound to the active owner setting and checked before retry', async (t) => {
  const { issue, client, human, state, brandId } = await setup(t)
  const sdk = await client((await issue({ independent: true })).token)
  const agentId = (await state()).agents[0].id
  await human('configure_learning', { ...config, agentId })
  const draft = await human('request_review', { title: 'Copy', body: 'Private wording' })
  await human('decide_review', {
    id: draft.id,
    version: 1,
    decision: 'changes_requested',
    comment: 'Be concise.',
  })
  const jobs = await call(sdk, 'search_tools', { brandId, query: 'list_learning_tasks' })
  assert.ok(jobs.tools.some((op: Args) => op.name === 'list_learning_tasks'))
  const args = { brandId, id: draft.id, version: 1, requestId: 'first' }
  const result = await call(sdk, 'claim_learning_task', args)
  assert.deepEqual(await call(sdk, 'claim_learning_task', args), result)
  await human('configure_learning', { version: 1, mode: 'paused' })
  await call(sdk, 'claim_learning_task', args, true)
  await call(
    sdk,
    'update_learning_task',
    { brandId, claimId: result.claimId, requestId: 'submit', ...instruction },
    true,
  )
  assert.equal((await state()).entries.length, 0)
})
