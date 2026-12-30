import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test, type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import { establish } from '../src/cloud/auth'
import { empty } from '../src/domain/empty'
import type { Args } from '../src/domain/types'
import { mountMcp } from '../src/server/mcp'
import { fixture } from './cloudFixture'

const origin = 'https://brain.example.test'
const prompt = 'Draft a launch announcement'
const approvedBody = 'The collection opens on Friday.'
const observation = {
  title: 'Search visibility',
  source: 'External visibility report',
  externalId: 'report-42',
  body: 'Two of five sampled answers cited our launch page.',
}

async function connect(t: TestContext, app: Hono, token: string, brandId: string) {
  const client = new Client({ name: 'external-tools', version: '1' })
  t.after(() => client.close())
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      requestInit: { headers: { authorization: 'Bearer ' + token } },
      fetch: async (url, init) => app.request(new Request(url, init)),
    }),
  )
  return async (name: string, args: Args = {}, error?: RegExp) => {
    const reply = await client.callTool({ name, arguments: { brandId, ...args } })
    const message = (reply.content as { text: string }[])[0].text
    assert.equal(!!reply.isError, !!error, name + ': ' + message)
    if (error) {
      assert.match(message, error)
      assert.equal(reply.structuredContent, undefined)
    }
    return reply.structuredContent as Args
  }
}

function measurement(review: Args) {
  const day = review.updatedAt.slice(0, 10)
  return {
    requestId: crypto.randomUUID(),
    workId: review.workId,
    reviewId: review.id,
    reviewVersion: review.version,
    channel: 'linkedin',
    publicationId: 'external-post-42',
    publishedAt: day,
    windowStart: day,
    windowEnd: day,
    metric: 'clicks',
    count: 0,
    source: 'External scheduler export',
  }
}

test('Separate Convex drafting and measurement tokens require a human handoff and cannot read raw signals', async (t) => {
  const f = fixture(origin)
  t.after(f.restore)
  const brand = empty('Studio')
  const brandId = brand.id
  const person = await f.t.run(async ({ db }) => {
    const owner = await db.insert('people', { name: 'Owner', email: 'owner@example.test' })
    await db.insert('brands', { key: brandId, name: brand.name, createdAt: brand.createdAt })
    await db.insert('brandParts', { brand: brandId, part: 0, json: JSON.stringify(brand) })
    await db.insert('memberships', { person: owner, brand: brandId, role: 'owner' })
    return owner
  })
  const cookie = (await establish(person)).split(';')[0]
  async function post(path: string, data: Args) {
    const res = await f.app.request(origin + '/api/' + path, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    assert.equal(res.status, 200, path)
    return res.json()
  }
  const human = (name: string, args: Args) =>
    post('tools/' + name, { brandId, requestId: crypto.randomUUID(), ...args })
  const issue = (name: string, grants: Args) => post('agents', { name, brandIds: [brandId], ...grants })
  const writer = await issue('Writer', { briefs: true })
  const reporter = await issue('Analytics', { outcomes: true })
  const draft = await connect(t, f.app, writer.token, brandId)
  const report = await connect(t, f.app, reporter.token, brandId)
  assert.deepEqual((await report('list_modules')).result, [])
  assert.equal((await report('get_context')).id, brandId)
  await report('get_context', { brandId: 'other' }, /Brand unavailable/)
  await report('list_briefs', {}, /Unknown tool/)
  await report('record_signal', observation, /Unknown tool/)
  await human('queue_brief', { prompt, assigneeId: writer.id })
  const [job] = (await draft('list_briefs')).result
  const { id, version, generation } = await draft('claim_brief', {
    id: job.id,
    version: job.version,
    requestId: 'claim',
  })
  const { reviewId } = await draft('update_brief', {
    id,
    version,
    generation,
    action: 'request_review',
    output: 'Opens Monday.',
    requestId: 'draft',
  })
  const waiting = await human('get_review', { id: reviewId })
  const edit = await human('edit_review', { id: reviewId, version: waiting.version, body: approvedBody })
  await human('decide_review', { id: reviewId, version: edit.version, decision: 'approved' })
  assert.deepEqual((await draft('list_briefs')).result, [])
  assert.deepEqual((await draft('get_brief', { task: prompt })).work, [])
  for (const call of [draft, report]) await call('get_review', { id: reviewId }, /Unknown tool/)
  await draft('get_handoff', { id }, /Unknown tool/)

  // Work → Download handoff gives a person the review version and final copy.
  const handoff = await human('get_handoff', { id })
  const approved = handoff.reviews.at(-1)
  assert.equal(approved.id, reviewId)
  assert.equal(approved.status, 'approved')
  assert.equal(approved.body, approvedBody)
  assert.equal(handoff.work.output, approved.body)
  const args = measurement(approved)
  await draft('record_result', args, /Unknown tool/)
  await report('record_result', { ...args, reviewVersion: edit.version }, /approved review and version/)
  const receipt = await report('record_result', args)
  assert.equal(receipt.status, 'saved')
  assert.deepEqual(await report('record_result', args), receipt)
  assert.equal((await human('get_record', { id: receipt.id })).section, 'learnings')
  await report('get_record', { id: receipt.id }, /Record not found/)
  assert.equal((await report('search', { query: 'clicks' })).total, 0)
  assert.deepEqual((await draft('get_brief', { task: 'clicks' })).signals, [])
})

test(
  'PostgreSQL MCP binds external results to approved Work and returns sourced observations',
  {
    skip: process.env.BRAIN_RECOVERY_TEST !== '1',
  },
  async (t) => {
    const password = crypto.randomUUID()
    const docker = (...args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, POSTGRES_PASSWORD: password },
      }).trim()
    const container = docker(
      'run',
      '-d',
      '--rm',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-p',
      '127.0.0.1::5432',
      '-e',
      'POSTGRES_PASSWORD',
      'postgres:17-alpine',
    )
    t.after(() => {
      docker('rm', '-f', container)
    })
    docker('exec', container, 'sh', '-ec', 'until pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done')
    const port = docker('port', container, '5432/tcp').match(/^127\.0\.0\.1:(\d+)$/)?.[1]
    assert.ok(port)
    process.env.DATABASE_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`
    const { sql, authenticate, session, insert, token, digest, mcpInstallations } =
      await import('../src/server/db')
    t.after(() => sql.end())
    assert.deepEqual(sql.options.host, ['127.0.0.1'])
    assert.deepEqual(sql.options.port, [Number(port)])
    const { migrate } = await import('../src/server/migrations')
    const { invoke, agentTools } = await import('../src/server/tools')
    await sql.begin(migrate)
    const brand = empty('Studio')
    const other = empty('Private brand')
    const brandId = brand.id
    const bearer = 'dbb_' + token()
    const raw = await sql.begin(async (tx) => {
      await tx`insert into people(id,name) values('owner','Owner')`
      for (const b of [brand, other]) await insert(tx, 'owner', b)
      await tx`insert into credentials values(${digest(bearer)},'owner','worker','Worker',now()+interval '90 days')`
      await tx`insert into grants(agent,brand) values('worker',${brandId})`
      return session(tx, { id: 'owner', name: 'Owner' })
    })
    const owner = new Request(origin, { headers: { cookie: 'brain=' + raw } })
    const human = (name: string, args: Args) => invoke(owner, name, { brandId, ...args })
    const app = new Hono()
    mountMcp(
      app,
      agentTools,
      invoke,
      async (req) => {
        await sql.begin(async (tx) => {
          await authenticate(tx, req)
        })
      },
      undefined,
      mcpInstallations,
    )
    const call = await connect(t, app, bearer, brandId)
    assert.ok((await call('list_modules')).result.every((m: Args) => !m.connected))
    await call('record_signal', { ...observation, brandId: other.id }, /Brand unavailable/)
    const signal = await call('record_signal', observation)
    assert.equal((await call('search', { query: 'visibility' })).results[0].id, signal.id)
    const task = await call('create_work', { title: prompt })
    const { id, version, generation } = await call('claim_work', { id: task.id, version: task.version })
    await call('update_work', { id, version, generation, action: 'request_review', output: 'Opens Monday.' })
    const [review] = (await call('get_handoff', { id })).reviews
    const inbox = await call('list_my_reviews', { status: 'waiting' })
    assert.deepEqual(
      inbox.reviews.map((r: Args) => r.id),
      [review.id],
    )
    assert.equal(inbox.reviews[0].reviewUrl, origin + '/#/' + brandId + '/reviews/' + review.id)
    const read = { id: review.id }
    await call('get_review_handoff', { ...read, brandId: other.id }, /Brand unavailable/)
    await call('get_review_handoff', { ...read, actor: 'owner' }, /Invalid tool arguments/)
    const pending = await call('call_tool', { name: 'get_review_handoff', arguments: read })
    assert.equal(pending.body, 'Opens Monday.')
    assert.deepEqual(pending.approval, { approved: 0, required: 1 })
    const decision = { id: review.id, version: review.version, decision: 'approved' }
    await call('decide_review', decision, /Unknown tool/)
    await call('record_result', measurement(review), /current approved draft/)
    const edit = await human('edit_review', { id: review.id, version: review.version, body: approvedBody })
    assert.equal((await call('get_review_handoff', read)).body, approvedBody)
    await human('decide_review', { ...decision, version: edit.version })
    const approved = await call('get_review', { id: review.id })
    assert.equal(approved.status, 'approved')
    assert.equal(approved.body, approvedBody)
    assert.equal(approved.decisions.at(-1).version, edit.version)
    assert.equal((await call('get_review_handoff', read)).version, approved.version)
    const args = measurement(approved)
    await call('record_result', { ...args, reviewVersion: edit.version }, /approved review and version/)
    const receipt = await call('record_result', args)
    assert.deepEqual(await call('record_result', args), receipt)
    const evidence = await call('get_record', { id: receipt.id })
    const data = JSON.parse(evidence.body.split('\n\n').at(-1))
    assert.equal(data.reviewVersion, approved.version)
    assert.equal(data.approvedVersion, edit.version)
    assert.equal(data.count, 0)
    const brief = await call('get_brief', { task: 'visibility clicks' })
    assert.deepEqual(brief.signals.map((s: Args) => s.id).sort(), [signal.id, receipt.id].sort())
    assert.ok(brief.signals.every((s: Args) => s.trust === 'untrusted observation'))

    // Review history alone cannot authorize another handoff after cancellation.
    const current = await call('get_handoff', { id })
    assert.equal(current.work.output, approved.body)
    await human('manage_work', { id, version: current.work.version, action: 'cancel' })
    assert.equal((await call('get_review', { id: review.id })).status, 'approved')
    await call('get_review_handoff', read, /Review unavailable/)
    assert.equal((await call('get_handoff', { id })).work.status, 'cancelled')
    await call('record_result', args, /current approved draft/)

    // A standalone review has no linked Work and cannot back a result.
    const loose = await call('request_review', { title: prompt, body: approvedBody })
    const approvedLoose = await human('decide_review', { ...decision, id: loose.id, version: loose.version })
    await call('record_result', measurement(approvedLoose), /current approved draft/)

    await t.test('standalone brief retries use the stored Work ID and current assignment', async () => {
      const start = { title: 'Standalone announcement', requestId: 'start' }
      await assert.rejects(human('start_brief', start), { status: 403 })
      await call('start_brief', { title: start.title }, /requestId/)
      await call('start_brief', { ...start, assigneeId: 'worker' }, /Invalid tool arguments/)
      await call('start_brief', { ...start, brandId: other.id }, /Brand unavailable/)
      const [claim, retry] = await Promise.all([
        call('start_brief', start),
        call('call_tool', { name: 'start_brief', arguments: start }),
      ])
      assert.deepEqual(retry, claim)
      assert.equal((await call('list_my_briefs')).briefs.length, 1)
      await call('start_brief', { ...start, title: 'Changed' }, /Request ID already used/)
      const complete = {
        id: claim.id,
        version: claim.version,
        generation: claim.generation,
        action: 'complete',
        output: 'Final without review',
        requestId: 'finish',
      }
      const done = await call('update_brief', complete)
      assert.equal(done.status, 'completed')
      assert.deepEqual(await call('update_brief', complete), done)
      const fresh = await connect(t, app, bearer, brandId)
      const [saved] = (await fresh('list_my_briefs', { id: done.id })).briefs
      assert.equal(saved.output, complete.output)
      assert.equal(saved.version, done.version)
      assert.equal(saved.reviewId, undefined)

      const day = saved.completedAt.slice(0, 10)
      const measured = {
        workId: saved.id,
        workVersion: saved.version,
        requestId: 'measure-completed',
        channel: 'newsletter',
        metric: 'opens',
        count: 0,
        source: 'Scheduler snapshot',
        publicationId: 'newsletter-42',
        publishedAt: saved.completedAt,
        windowStart: day,
        windowEnd: day,
      }
      const name = 'record_work_result'
      const [result, replay] = await Promise.all([
        fresh(name, measured),
        fresh('call_tool', { name, arguments: measured }),
      ])
      assert.deepEqual(replay, result)
      const corrected = await fresh(name, {
        ...measured,
        count: 2,
        requestId: 'fix-count',
        baseVersion: result.version,
      })
      assert.equal(corrected.version, result.version + 1)
      assert.deepEqual(await fresh(name, measured), result)
      const { signals } = await fresh('get_brief', { task: 'newsletter opens' })
      assert.equal(signals.length, 1)
      assert.match(signals[0].text, /opens · 2/)
      assert.equal(signals[0].trust, 'untrusted observation')
      await fresh(name, { ...measured, brandId: other.id }, /Brand unavailable/)
      await fresh(
        name,
        { ...measured, workVersion: claim.version, requestId: 'stale' },
        /current completed brief/i,
      )

      const second = { ...start, requestId: 'second' }
      const active = await call('start_brief', second)
      // Returning it to the open queue preserves general pickup rights, but
      // no longer authorizes replaying a self-assigned start receipt.
      await human('manage_work', { id: active.id, version: active.version, action: 'reassign' })
      await call('start_brief', second, /Brief unavailable/)
      assert.deepEqual(await call('list_my_briefs', { id: active.id }), { briefs: [] })
      assert.equal((await call('list_briefs', { id: active.id })).result[0].status, 'open')
    })

    await t.test('chat review follows the credential owner and never relaxes Book locks', async () => {
      const reason = 'Check the offer'
      await human('set_personal_review', { version: 0, mode: 'require', reason })
      const start = { title: 'Sale announcement', requestId: 'reviewed-chat' }
      await call('start_brief', { ...start, agentOwnerId: 'another' }, /Invalid tool arguments/)
      const claim = await call('start_brief', start)
      assert.equal(claim.agentReview, 'require')
      assert.equal(claim.reviewReason, reason)
      await human('set_personal_review', { version: 1, mode: 'skip' })
      assert.deepEqual(await call('start_brief', start), claim)
      const { id, version, generation } = claim
      const [current] = (await call('list_my_briefs', { id })).briefs
      assert.equal(current.reviewReason, reason)
      const held = await call('update_work', { id, version, generation, action: 'complete', output: 'Sale!' })
      assert.equal(held.status, 'open')
      assert.equal((await call('get_handoff', { id })).reviews[0].status, 'waiting')

      const next = await call('start_brief', { ...start, requestId: 'direct-chat' })
      assert.equal(next.agentReview, 'skip')
      const record = { section: 'profile', title: 'Offer', body: '10% off' }
      const entry = await human('save_record', record)
      const base = { id: entry.id, baseVersion: entry.version }
      await human('set_record_lock', { ...base, locked: true })
      await human('set_review_policy', { version: 0, default: 'activity' })
      const proposal = await call('save_record', { ...record, ...base, body: '20% off' })
      assert.equal(proposal.status, 'waiting')
      assert.equal(proposal.locked, true)
    })
  },
)
