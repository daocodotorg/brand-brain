import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { digest, gateway, token } from '../src/cloud/auth'
import type { fixture } from './cloudFixture'
import type { Args } from '../src/domain/types'
import { bearer, call, origin, setup } from './cloudMcpFixture'

const { run } = await import(new URL('../scripts/brain.mjs', import.meta.url).href)

test('hosted discovery finds optional review and measurement writes without installations', async (t) => {
  const { brandId, issue, client } = await setup(t)
  const writer = await client((await issue({ briefs: true, outcomes: true })).token)
  const reader = await client((await issue()).token)
  const find = async (sdk: Client, query: string) =>
    (await call(sdk, 'search_tools', { brandId, query, effect: 'write' })).tools
  const [review] = await find(writer, 'request review')
  assert.equal(review.name, 'update_brief')
  assert.match(review.inputSchema.properties.action.description, /request_review/)
  assert.match(review.inputSchema.properties.action.description, /complete/)
  assert.ok((await find(writer, 'report metrics')).some((op: Args) => op.name === 'record_result'))
  assert.match(writer.getInstructions()!, /complete.*request_review only/)
  assert.deepEqual(await find(reader, 'request review'), [])
  assert.deepEqual(await find(reader, 'report metrics'), [])
})

const sharedIP = '192.0.2.1'
function mcpPost(f: ReturnType<typeof fixture>, key?: string, ip = sharedIP) {
  return f.app.request(origin + '/mcp', {
    method: 'POST',
    headers: {
      'x-real-ip': ip,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(key && bearer(key)),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
}

test('hosted MCP limits survive bursts, token rotation and IP changes without spending login attempts', async (t) => {
  const { f, issue, request } = await setup(t)
  const [first, second, third] = await Promise.all([issue(), issue(), issue()])
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  // Three connections sharing an IP can each exceed the old 60/minute ceiling.
  for (let batch = 0; batch < 20; batch++) {
    const responses = await Promise.all(
      [first, second, third].flatMap(({ token }) => Array.from({ length: 6 }, () => mcpPost(f, token))),
    )
    for (const res of responses) {
      assert.equal(res.status, 200)
      assert.ok((await res.json()).result.tools.some((tool: Args) => tool.name === 'search_tools'))
    }
  }
  const rotated = 'dbb_' + token()
  await f.t.run(({ db }) => db.patch(first.id, { hash: digest(rotated) }))
  for (let i = 0; i < 120; i++) assert.equal((await mcpPost(f, rotated)).status, 200)
  now += 12_500
  const blocked = await mcpPost(f, rotated, '192.0.2.2')
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers.get('retry-after'), '48')
  assert.match(blocked.headers.get('cache-control')!, /no-store/)
  assert.match((await blocked.json()).error, /48 seconds.*requestId/)
  assert.equal((await mcpPost(f, second.token)).status, 200)

  const login = (status: number) =>
    request(
      '/api/auth/email/verify',
      { email: 'test@example.test', code: 'bad' },
      { 'x-real-ip': sharedIP },
      status,
    )
  for (let i = 0; i < 60; i++) await login(401)
  await login(429)
  // The same IP has 119 MCP requests left, independent of sign-in.
  for (let i = 0; i < 119; i++) assert.equal((await mcpPost(f, third.token)).status, 200)
  const ipLimit = await mcpPost(f, second.token)
  assert.equal(ipLimit.status, 429)
  assert.equal(ipLimit.headers.get('retry-after'), '48')
  assert.equal((await mcpPost(f, second.token, '192.0.2.2')).status, 200)
  now += 48_000
  assert.equal((await mcpPost(f, rotated)).status, 200)
  await login(429)
})

test('anonymous, malformed, bogus and demoted credentials share a bounded pre-auth allowance', async (t) => {
  const { f, issue, role } = await setup(t)
  const agent = await issue()
  await role('editor')
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (let i = 0; i < 15; i++) {
    for (const key of [undefined, 'malformed', 'dbb_' + token(), agent.token]) {
      const response = await mcpPost(f, key)
      assert.equal(response.status, 401)
      assert.match(response.headers.get('www-authenticate')!, /^Bearer/)
    }
  }
  const denied = await mcpPost(f, 'dbb_' + token())
  assert.equal(denied.status, 429)
  assert.equal(denied.headers.get('retry-after'), '60')
  const tickets = await f.t.run(({ db }) => db.query('tickets').collect())
  assert.equal(tickets.filter((row) => row.key.startsWith('rate:mcp-')).length, 2)
  assert.ok(!JSON.stringify(tickets).includes(agent.token))
  assert.equal((await mcpPost(f, agent.token, '192.0.2.2')).status, 401)
  now += 61_000
  await role('owner')
  assert.equal((await mcpPost(f, agent.token)).status, 200)
})

test('Hosted grants require a current human owner and a single brand. Bearers never inherit cookies.', async (t) => {
  const { f, cookie, role, brandId, other, issue, client, request, tool, state } = await setup(t)
  await request('/mcp', {}, { cookie }, 401)
  await request('/mcp', undefined, {}, 405, 'GET')
  await issue({ brandIds: [brandId, other] }, 400)
  await issue({ modules: ['social'] }, 400)
  await issue({ person: 'someone-else', role: 'owner' }, 400)
  await issue({}, 401, { cookie: '' })
  await role('editor')
  await issue({}, 403)
  await role('viewer')
  await issue({}, 403)
  await role('owner')
  const { id, token } = await issue()
  assert.match(token, /^dbb_[\w-]{43}$/)
  const row = await f.t.run(({ db }) => db.query('agents').unique())
  assert.equal(row?.hash, digest(token))
  assert.ok(!JSON.stringify(row).includes(token))
  await issue({}, 403, bearer(token))
  await request('/api/tools/connect_module', { brandId }, { cookie, ...bearer(token) }, 404)
  await request('/api/tools/whoami', {}, { cookie, authorization: '' }, 401)
  await request('/mcp', {}, { ...bearer(token), origin: 'https://elsewhere.example' }, 403)
  const sdk = await client(token)
  assert.deepEqual(await call(sdk, 'whoami'), { id, name: 'Reader', kind: 'agent' })
  assert.deepEqual((await call(sdk, 'list_brands')).result, [
    { id: brandId, name: 'Roastery', role: 'viewer' },
  ])
  await call(sdk, 'get_context', { brandId: other }, true)
  await call(sdk, 'search_tools', { brandId: other }, true)
  await call(sdk, 'call_tool', { brandId, name: 'get_context', arguments: { brandId: other } }, true)
  for (const name of [
    'save_record',
    'decide_review',
    'set_review_policy',
    'connect_module',
    'list_messages',
    'get_activity',
    'list_work',
    'create_brand',
  ]) {
    await call(sdk, name, { brandId }, true)
    await tool(token, name, { brandId }, 404)
  }
  await tool(token, 'get_context', { brandId, role: 'owner' }, 400)
  await tool(token, 'call_tool', { brandId, name: 'get_context' }, 404)
  await tool(token, 'get_context', { brandId: other }, 403)
  await tool(token, 'get_context', { brandId })
  const [summary] = (await state()).agents
  assert.equal(summary.id, id)
  assert.ok(summary.lastSuccess)
  // A credential that can read the Book cannot accept a Work assignment.
  const unassignable = await request('/api/tools/list_agents', { brandId }, { cookie })
  assert.deepEqual(unassignable, [])
  assert.equal(summary.briefs, false)
  assert.deepEqual(Object.keys(summary).sort(), [
    'access',
    'briefs',
    'expires',
    'id',
    'lastSuccess',
    'media',
    'name',
  ])
  assert.deepEqual(summary.access, { modules: [], outcomes: false, reporter: false })
  await role('editor')
  await assert.rejects(sdk.listTools(), { code: 401 })
  await request('/api/agents/' + id, undefined, { cookie }, 403, 'DELETE')
  await role('owner')
  await request('/api/agents/' + id, undefined, { cookie, ...bearer(token) }, 403, 'DELETE')
  await request('/api/agents/' + id, undefined, { cookie }, 200, 'DELETE')
  assert.deepEqual((await state()).agents, [])
  await assert.rejects(sdk.listTools(), { code: 401 })
  await tool(token, 'whoami', {}, 401)
  const expiring = await issue()
  await f.t.run(async ({ db }) => {
    const agent = await db.query('agents').unique()
    assert.ok(agent)
    await db.patch(agent._id, { expires: Date.now() - 1 })
  })
  await tool(expiring.token, 'whoami', {}, 401)
})

test('Book reads withhold schedules, signals, Work, reviews, authors and private installations', async (t) => {
  const { brandId, issue, human, client, tool } = await setup(t)
  const { id } = await human('save_record', { title: 'Coffee', section: 'profile', body: 'Roast Monday' })
  await human('save_record', {
    id,
    baseVersion: 1,
    title: 'Private launch',
    section: 'profile',
    body: 'Private roast',
    effectiveFrom: '2099-01-01',
  })
  const signal = await human('record_signal', {
    title: 'Private coffee',
    source: 'private',
    body: 'Private report',
  })
  await human('create_work', { title: 'Private coffee launch' })
  await human('request_review', {
    title: 'Private coffee',
    body: 'Private draft',
    record: { title: 'Private coffee', body: 'Private goal', section: 'goals' },
  })
  const { token } = await issue()
  const sdk = await client(token)
  const names = (await sdk.listTools()).tools.map((t) => t.name)
  assert.deepEqual(names.sort(), [
    'call_tool',
    'get_brief',
    'get_record',
    'list_brands',
    'list_modules',
    'search',
    'search_tools',
    'whoami',
  ])
  assert.deepEqual((await call(sdk, 'search_tools', { brandId, module: 'social' })).tools, [])
  assert.deepEqual((await call(sdk, 'list_modules', { brandId })).result, [])
  const brief = await call(sdk, 'get_brief', { brandId, task: 'coffee' })
  const record = await call(sdk, 'get_record', { brandId, id })
  assert.equal(record.body, 'Roast Monday')
  assert.equal(record.latestVersion, 1)
  assert.equal(record.author, undefined)
  const search = await call(sdk, 'search', { brandId, query: 'coffee' })
  assert.equal(search.total, 1)
  assert.doesNotMatch(JSON.stringify([brief, record, search]), /private/i)
  await call(sdk, 'get_record', { brandId, id, at: '2099-01-01' }, true)
  await tool(token, 'get_record', { brandId, id: signal.id }, 404)
  await tool(token, 'get_review', { brandId, id }, 403)
  const full = await client(token, true)
  assert.deepEqual(
    (await full.listTools()).tools.map((t) => t.name).sort(),
    (await tool(token, 'list_capabilities', { brandId })).sort(),
  )
})

test('Brain can submit a brief and report external results after human approval without modules', async (t) => {
  const { brandId, issue, human, client, state } = await setup(t)
  const { token } = await issue({ briefs: true, media: true, outcomes: true })
  const sdk = await client(token)
  assert.deepEqual((await call(sdk, 'list_modules', { brandId })).result, [])
  const { id, version } = await human('queue_brief', { prompt: 'Draft a launch post for our scheduler.' })
  const claim = await call(sdk, 'claim_brief', { brandId, id, version, requestId: 'claim' })
  const submitted = await call(sdk, 'update_brief', briefUpdate(brandId, claim, 'request_review', 'Launch!'))
  const [review] = (await state()).reviews
  assert.equal(submitted.reviewId, review.id)
  assert.equal(review.status, 'waiting')
  const report = ({ version, updatedAt }: Args) => ({
    brandId,
    requestId: 'external',
    reviewId: review.id,
    reviewVersion: version,
    workId: id,
    channel: 'threads',
    publicationId: 'external-post-42',
    publishedAt: updatedAt.slice(0, 10),
    windowStart: updatedAt.slice(0, 10),
    windowEnd: updatedAt.slice(0, 10),
    metric: 'clicks',
    count: 8,
    source: 'Fixture scheduler',
  })
  await call(sdk, 'record_result', report(review), true)
  const decision = { id: review.id, version: review.version, decision: 'approved' }
  await call(sdk, 'decide_review', { brandId, ...decision }, true)
  const approved = await human('decide_review', decision)
  const saved = await call(sdk, 'record_result', report(approved))
  assert.equal(saved.status, 'saved')
})

test('Independent MCP outcome grants require signed current Work and cannot promote evidence', async (t) => {
  const { brandId, issue, human, client, state } = await setup(t)
  const task = await human('create_work', { title: 'Landing page' })
  const claim = await human('claim_work', { id: task.id, version: task.version })
  const work = await human('update_work', {
    id: task.id,
    version: claim.version,
    generation: claim.generation,
    action: 'request_review',
    output: 'Current copy',
  })
  const [review] = (await state()).reviews
  const approved = await human('decide_review', {
    id: review.id,
    version: review.version,
    decision: 'approved',
  })
  const sdk = await client((await issue({ outcomes: true })).token)
  const search = await call(sdk, 'search_tools', { brandId, query: 'record_result' })
  assert.equal(search.tools[0].name, 'record_result')
  const day = approved.updatedAt.slice(0, 10)
  const args = {
    brandId,
    requestId: 'independent',
    reviewId: approved.id,
    reviewVersion: approved.version,
    workId: task.id,
    channel: 'web',
    publicationId: 'landing-page',
    publishedAt: day,
    windowStart: day,
    windowEnd: day,
    metric: 'signups',
    count: 0,
    source: 'Fixture only',
  }
  const result = await call(sdk, 'record_result', args)
  assert.equal(result.status, 'saved')
  await call(sdk, 'save_record', { brandId, title: 'Promote', body: 'No.', section: 'goals' }, true)
  await human('manage_work', { id: task.id, version: work.version, action: 'cancel' })
  await call(sdk, 'record_result', args, true)
})

test('A workspace at its content limit can still revoke a credential', async (t) => {
  const { f, brandId, cookie, issue, request, tool } = await setup(t)
  const { id, token } = await issue()
  await f.t.run(async ({ db }) => {
    const row = await db
      .query('brandParts')
      .withIndex('part', (q) => q.eq('brand', brandId))
      .unique()
    assert.ok(row)
    const book = JSON.parse(row.json)
    book.settings.padding = ''
    book.settings.padding = 'x'.repeat(3_499_999 - JSON.stringify(book).length)
    const json = JSON.stringify(book)
    await db.patch(row._id, { json: json.slice(0, 200000) })
    for (let start = 200000; start < json.length; start += 200000)
      await db.insert('brandParts', {
        brand: brandId,
        part: start / 200000,
        json: json.slice(start, start + 200000),
      })
  })
  const result = await request('/api/agents/' + id, undefined, { cookie }, 200, 'DELETE')
  assert.equal(result.ok, true)
  assert.match(result.warning, /revoked/i)
  await tool(token, 'whoami', {}, 401)
})

function briefUpdate(brandId: string, { id, version, generation }: Args, action: string, output?: string) {
  return { brandId, id, version, generation, action, output, requestId: crypto.randomUUID() }
}

test('Brief access is opt-in and picks up earlier requests without exposing other Work', async (t) => {
  const { brandId, other, cookie, issue, human, request, tool, client, state } = await setup(t)
  const prompt = 'Draft a welcome email for new subscribers.'
  const first = await human('queue_brief', { prompt, requestId: 'welcome' })
  assert.equal(first.brief, true)
  assert.equal(first.description, prompt)
  assert.equal((await human('queue_brief', { prompt, requestId: 'welcome' })).id, first.id)
  const privateTask = await human('create_work', { title: 'Private card' })
  const media = await issue({ media: true })
  const writer = await issue({ briefs: true })
  const peer = await issue({ briefs: true })
  assert.equal((await state()).agents.find((a) => a.id === writer.id)?.briefs, true)
  const args = { brandId, prompt, requestId: 'target' }
  await request('/api/tools/queue_brief', { ...args, assigneeId: media.id }, { cookie }, 400)
  await tool(writer.token, 'queue_brief', args, 404)
  await tool(writer.token, 'list_work', { brandId }, 404)
  await tool(media.token, 'list_briefs', { brandId }, 403)
  await tool(writer.token, 'list_briefs', { brandId: other }, 403)
  const target = await human('queue_brief', { prompt: 'Private rewrite', assigneeId: writer.id })
  const sdk = await client(writer.token)
  const discovery = await call(sdk, 'search_tools', { brandId, query: 'list_briefs' })
  assert.equal(discovery.tools[0].name, 'list_briefs')
  const inbox = await call(sdk, 'call_tool', { brandId, name: 'list_briefs', arguments: {} })
  const open = ({ id, title, description, version }: Args) => ({
    id,
    title,
    prompt: description,
    version,
    status: 'open',
  })
  assert.deepEqual(inbox.result, [open(first), open(target)])
  assert.deepEqual(await tool(peer.token, 'list_briefs', { brandId }), [open(first)])
  const claim = ({ id, version }: Args) => ({ brandId, id, version, requestId: 'claim' })
  await call(sdk, 'claim_brief', claim(privateTask), true)
  await call(await client(peer.token), 'claim_brief', claim(target), true)
  await tool(media.token, 'claim_brief', claim(first), 403)
  await request('/api/agents/' + writer.id, undefined, { cookie }, 200, 'DELETE')
  assert.deepEqual(await tool(peer.token, 'list_briefs', { brandId }), [open(first)])
  const revoked = (await state()).work.find((w) => w.id === target.id)
  assert.ok(revoked)
  const moved = await human('manage_work', {
    id: target.id,
    version: revoked.version,
    action: 'reassign',
    assigneeId: peer.id,
  })
  assert.deepEqual(await tool(peer.token, 'list_briefs', { brandId }), [open(first), open(moved)])
})

test('Two MCP clients race for one brief. Expiry and reassignment invalidate earlier claims.', async (t) => {
  const { brandId, issue, human, client, state, tool } = await setup(t)
  await human('queue_brief', { prompt: 'Summarize the latest roast notes.' })
  const agents = [await issue({ briefs: true }), await issue({ briefs: true })]
  const clients = await Promise.all(agents.map((a) => client(a.token)))
  const list = async (sdk: Client) => (await call(sdk, 'list_briefs', { brandId })).result
  const [{ id, version }] = await list(clients[0])
  const args = { brandId, id, version, requestId: 'race' }
  const results = await Promise.all(
    clients.map((sdk) => sdk.callTool({ name: 'claim_brief', arguments: args })),
  )
  assert.equal(results.filter((r) => !r.isError).length, 1)
  const winner = results.findIndex((r) => !r.isError)
  const [first, second] = [clients[winner], clients[1 - winner]]
  const claim = results[winner].structuredContent as Args
  assert.equal(claim.status, 'claimed')
  assert.ok(Date.parse(claim.expiresAt) > Date.now())
  assert.deepEqual(await tool(agents[winner].token, 'claim_brief', args), claim)
  await tool(agents[1 - winner].token, 'claim_brief', args, 409)
  assert.deepEqual(await list(second), [])
  assert.equal((await list(first))[0].generation, claim.generation)
  // Convex pins each transaction's clock from Date.now().
  t.mock.method(Date, 'now', () => Date.parse(claim.expiresAt))
  await call(first, 'update_brief', briefUpdate(brandId, claim, 'renew'), true)
  const [expired] = await list(second)
  assert.equal(expired.status, 'open')
  const next = await call(second, 'claim_brief', { ...args, version: expired.version, requestId: 'retry' })
  assert.ok(next.generation > claim.generation)
  const stale = { ...briefUpdate(brandId, next, 'renew'), generation: claim.generation }
  await call(second, 'update_brief', stale, true)
  await call(first, 'update_brief', briefUpdate(brandId, next, 'release'), true)
  const renewed = await call(second, 'update_brief', briefUpdate(brandId, next, 'renew'))
  const moved = await human('manage_work', {
    id,
    version: renewed.version,
    action: 'reassign',
    assigneeId: agents[winner].id,
  })
  await call(second, 'update_brief', briefUpdate(brandId, renewed, 'complete', 'Stale'), true)
  assert.deepEqual(await list(second), [])
  const current = await call(first, 'claim_brief', { ...args, version: moved.version, requestId: 'current' })
  await call(first, 'update_brief', briefUpdate(brandId, current, 'complete'), true)
  const done = briefUpdate(brandId, current, 'complete', 'Cocoa and cherry.')
  const completed = await call(first, 'update_brief', done)
  assert.equal(completed.status, 'completed')
  assert.deepEqual(await tool(agents[winner].token, 'update_brief', done), completed)
  await tool(agents[winner].token, 'update_brief', { ...done, output: 'Changed' }, 409)
  assert.deepEqual(await list(first), [])
  const book = await state()
  assert.equal(book.work[0].output, done.output)
  assert.equal(book.reviews.length, 0)
})

test('Targeted briefs keep their audience across release and review, then close on approval', async (t) => {
  const { brandId, issue, human, client, tool, state } = await setup(t)
  const writer = await issue({ briefs: true })
  const peer = await issue({ briefs: true })
  const sdk = await client(writer.token)
  const list = (token = writer.token) => tool(token, 'list_briefs', { brandId })
  const { id } = await human('queue_brief', { prompt: 'Draft a headline', assigneeId: writer.id })
  const claim = (version: number, denied = false) =>
    call(sdk, 'claim_brief', { brandId, id, version, requestId: crypto.randomUUID() }, denied)
  const update = (claim: Args, action: string, output?: string) =>
    call(sdk, 'update_brief', briefUpdate(brandId, claim, action, output))
  const [open] = await list()
  const released = await update(await claim(open.version), 'release')
  assert.deepEqual(await list(peer.token), [])
  const submitted = await update(await claim(released.version), 'request_review', 'Roast day')
  const [review] = (await state()).reviews
  assert.equal(submitted.reviewId, review.id)
  assert.equal(review.workId, id)
  assert.equal(review.submittedBy.id, writer.id)
  assert.equal(review.body, 'Roast day')
  assert.equal(review.status, 'waiting')
  assert.deepEqual(await list(), [])
  const context = async (token: string) => tool(token, 'get_brief', { brandId, task: 'headline' })
  const own = await context(writer.token)
  assert.deepEqual(own.work, [
    {
      id,
      title: 'Draft a headline',
      version: submitted.version,
      status: 'open',
      reviewId: review.id,
      reviewStatus: 'waiting',
    },
  ])
  assert.doesNotMatch(JSON.stringify(own), /Roast day/)
  assert.deepEqual((await context(peer.token)).work, [])
  assert.deepEqual((await context((await issue()).token)).work, [])
  await claim(submitted.version, true)
  const comment = 'Add the day of the week.'
  await human('decide_review', {
    id: review.id,
    version: review.version,
    decision: 'changes_requested',
    comment,
  })
  assert.deepEqual(await list(peer.token), [])
  const returned = await context(writer.token)
  assert.equal(returned.work[0].reviewStatus, 'changes_requested')
  assert.ok(!JSON.stringify(returned).includes(comment))
  const [revision] = await list()
  assert.equal(revision.feedback, comment)
  assert.equal(revision.output, review.body)
  const revised = await update(await claim(revision.version), 'request_review', 'Monday is roast day')
  assert.equal(revised.reviewId, review.id)
  const latest = (await state()).reviews[0]
  await human('decide_review', { id: latest.id, version: latest.version, decision: 'approved' })
  assert.deepEqual(await list(), [])
  assert.deepEqual((await context(writer.token)).work, [])
  const [finished] = (await state()).work
  assert.equal(finished.status, 'completed')
  assert.equal(finished.output, 'Monday is roast day')
})

test('Related work follows the latest submitter and drops a reassigned brief', async (t) => {
  const { brandId, issue, human, tool } = await setup(t)
  const writer = await issue({ briefs: true })
  const peer = await issue({ briefs: true })
  const task = 'Compare roast profiles'
  const related = async (token: string) => (await tool(token, 'get_brief', { brandId, task })).work
  const { id, version } = await human('queue_brief', { prompt: task })
  const claim = await tool(writer.token, 'claim_brief', {
    brandId,
    id,
    version,
    requestId: crypto.randomUUID(),
  })
  const first = await tool(
    writer.token,
    'update_brief',
    briefUpdate(brandId, claim, 'request_review', 'First draft'),
  )
  assert.equal((await related(writer.token))[0].reviewId, first.reviewId)
  assert.deepEqual(await related(peer.token), [])
  await human('decide_review', {
    id: first.reviewId,
    version: 1,
    decision: 'changes_requested',
    comment: 'Include tasting notes.',
  })
  const [open] = await tool(peer.token, 'list_briefs', { brandId })
  await human('manage_work', { id, version: open.version, action: 'reassign', assigneeId: peer.id })
  assert.deepEqual(await related(writer.token), [])
  assert.deepEqual(await related(peer.token), [])
  const [assigned] = await tool(peer.token, 'list_briefs', { brandId })
  const next = await tool(peer.token, 'claim_brief', {
    brandId,
    id,
    version: assigned.version,
    requestId: crypto.randomUUID(),
  })
  const second = await tool(
    peer.token,
    'update_brief',
    briefUpdate(brandId, next, 'request_review', 'Updated draft'),
  )
  assert.equal(second.reviewId, first.reviewId)
  assert.equal((await related(peer.token))[0].reviewId, second.reviewId)
  assert.deepEqual(await related(writer.token), [])
})

test('Media access is explicit and only exposes active assigned briefs via MCP', async (t) => {
  const { brandId, other, human, issue, client, request, tool, cookie, state } = await setup(t)
  const worker = await issue({ media: true })
  const plain = await issue()
  const otherAgent = await issue({ media: true })
  await issue({ reporter: true, outcomes: true, modules: ['social'], media: true }, 400)
  const op = 'list_media_requests'
  const args = {
    brandId,
    requestId: crypto.randomUUID(),
    assigneeId: worker.id,
    kind: 'image',
    format: 'portrait',
    prompt: 'Photograph of a cup',
    referenceIds: [],
  }
  const create = (fields: Args, status: number) =>
    request('/api/tools/request_media', { ...args, ...fields }, { cookie }, status)
  await create({ assigneeId: plain.id }, 400)
  await create({ referenceIds: ['wrong'] }, 400)
  await create({ kind: 'text' }, 400)
  await create({ format: 'unknown' }, 400)
  await tool(worker.token, 'request_media', args, 404)
  await tool(plain.token, op, { brandId }, 403)
  const sent = await create({}, 200)
  assert.equal((await create({}, 200)).id, sent.id)
  await human('create_work', { title: 'Unrelated card' })
  const sdk = await client(worker.token)
  const discovery = await call(sdk, 'search_tools', { brandId, query: op })
  assert.equal(discovery.tools[0].name, op)
  const briefs = await call(sdk, 'call_tool', { brandId, name: op, arguments: {} })
  assert.deepEqual(briefs.result, [
    {
      id: sent.id,
      version: 1,
      prompt: args.prompt,
      kind: 'image',
      format: 'portrait',
      aspectRatio: '4:5',
      references: [],
    },
  ])
  assert.deepEqual(await tool(otherAgent.token, op, { brandId }), [])
  await call(sdk, 'call_tool', { brandId: other, name: op, arguments: {} }, true)
  const moved = await human('manage_work', {
    id: sent.id,
    version: 1,
    action: 'reassign',
    assigneeId: otherAgent.id,
  })
  assert.deepEqual(await tool(worker.token, op, { brandId }), [])
  assert.equal((await tool(otherAgent.token, op, { brandId }))[0].version, moved.version)
  await human('manage_work', { id: moved.id, version: moved.version, action: 'pause' })
  assert.deepEqual(await tool(otherAgent.token, op, { brandId }), [])
  assert.equal((await state()).reviews.length, 0)
})

test('MCP media workers race for one queued request. Only the winner can read references and deliver.', async (t) => {
  const { brandId, issue, human, client, f, cookie, state, tool } = await setup(t)
  const base = '/api/brands/' + brandId + '/assets'
  function upload(name: string, headers: HeadersInit) {
    const body = new FormData()
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ncO8AAAAASUVORK5CYII=',
      'base64',
    )
    body.set('file', new File([png], name, { type: 'image/png' }))
    return f.app.request(origin + base, { method: 'POST', body, headers: { origin, ...headers } })
  }
  const file = await (await upload('Private.png', { cookie, 'x-daoco-library': '1' })).json()
  const task = await human('request_media', {
    kind: 'image',
    prompt: 'Draw the cup',
    format: 'square',
    referenceIds: [file.id],
  })
  assert.equal(task.media.queue, true)
  const args = { brandId, id: task.id, version: task.version, requestId: 'pickup' }
  const name = 'claim_media_request'
  const plain = await issue({ briefs: true })
  await tool(plain.token, name, args, 403)
  await call(await client(plain.token), name, args, true)
  const workers = [await issue({ media: true }), await issue({ media: true })]
  const clients = await Promise.all(workers.map((w) => client(w.token, true)))
  const list = async (i: number) => (await call(clients[i], 'list_media_requests', { brandId })).result
  const [open] = await list(0)
  assert.equal(open.claimRequired, true)
  assert.deepEqual(open.references, [])
  assert.ok(!JSON.stringify(open).includes(file.id) && !JSON.stringify(open).includes(file.name))
  function headers(i: number, version: number) {
    return {
      ...bearer(workers[i].token),
      'x-daoco-media-request': task.id,
      'x-daoco-media-version': String(version),
    }
  }
  const read = (i: number, version: number) =>
    f.app.request(origin + base + '/' + file.id, { headers: headers(i, version) })
  assert.equal((await read(0, open.version)).status, 403)
  assert.equal((await upload('Early.png', headers(0, open.version))).status, 403)
  const claims = await Promise.all(clients.map((sdk) => sdk.callTool({ name, arguments: args })))
  assert.equal(claims.filter((r) => !r.isError).length, 1)
  const winner = claims.findIndex((r) => !r.isError)
  const loser = 1 - winner
  const held = claims[winner].structuredContent as Args
  assert.ok(held.version > task.version && held.status === 'claimed')
  assert.equal(held.references[0].id, file.id)
  assert.equal(held.references[0].key, undefined)
  assert.deepEqual(await list(winner), [held])
  assert.deepEqual(await list(loser), [])
  assert.deepEqual(await call(clients[winner], name, args), held)
  assert.equal((await read(winner, open.version)).status, 409)
  assert.equal((await read(loser, held.version)).status, 403)
  assert.equal((await read(winner, held.version)).status, 200)
  assert.equal((await upload('Other.png', headers(loser, held.version))).status, 403)
  const delivery = await upload('Final.png', headers(winner, held.version))
  assert.equal(delivery.status, 200)
  assert.equal((await upload('Duplicate.png', headers(winner, held.version))).status, 403)
  await call(clients[winner], name, args, true)
  const brand = await state()
  assert.equal(brand.assets.length, 2)
  assert.equal(brand.work[0].media?.assetId, (await delivery.json()).id)
  assert.equal(brand.work[0].status, 'completed')
  assert.equal(brand.reviews.length, 0)
})

test('expired and reassigned media claims cannot replay a receipt, even after another pickup', async (t) => {
  const { brandId, human, issue, client, request, cookie, state } = await setup(t)
  const { id, version } = await human('request_media', {
    kind: 'video',
    format: 'vertical',
    prompt: 'Film a cup',
  })
  const worker = await issue({ media: true })
  const peer = await issue({ media: true })
  const first = await client(worker.token)
  const second = await client(peer.token)
  const name = 'claim_media_request'
  const args = { brandId, id, version, requestId: 'first' }
  const held = await call(first, name, args)
  t.mock.method(Date, 'now', () => Date.parse(held.expiresAt))
  await call(first, name, args, true)
  const [open] = (await call(second, 'list_media_requests', { brandId })).result
  const next = { ...args, version: open.version, requestId: 'next' }
  const picked = await call(second, name, next)
  await call(first, name, args, true)
  await human('manage_work', { id, version: picked.version, action: 'reassign', assigneeId: worker.id })
  await call(second, name, next, true)
  await request('/api/agents/' + worker.id, undefined, { cookie }, 200, 'DELETE')
  assert.deepEqual((await call(second, 'list_media_requests', { brandId })).result, [])
  const [privateTask] = (await state()).work
  await call(second, name, { ...args, version: privateTask.version, requestId: 'forbidden' }, true)
})
