// With BASE_URL and SETUP_TOKEN set for an empty local installation:
// node --test tests/mcp-live.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

function localOrigin() {
  assert.ok(process.env.BASE_URL, 'Set BASE_URL to a fresh disposable local server')
  const url = URL.parse(process.env.BASE_URL)
  assert.ok(
    url &&
      ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash,
    'BASE_URL must be a loopback HTTP(S) origin',
  )
  return url.origin
}

// Only the person uses the web API. Agent actions always use the SDK over HTTP.
async function enrollOwner(origin) {
  const setupToken = process.env.SETUP_TOKEN
  assert.ok(setupToken, 'Set SETUP_TOKEN to the disposable server’s setup secret')
  let cookie
  async function request(path, data, method = data ? 'POST' : 'GET') {
    const headers = cookie ? { cookie } : {}
    if (data) headers['Content-Type'] = 'application/json'
    const response = await fetch(origin + path, {
      method,
      headers,
      body: JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    // Responses to setup and enrollment contain credentials. Never print them.
    assert.ok(response.ok, method + ' ' + path + ' returned ' + response.status)
    if (path === '/api/setup') {
      cookie = response.headers.getSetCookie()[0]?.split(';')[0]
      assert.ok(cookie, 'Missing owner session')
    }
    return response.json()
  }

  assert.equal((await request('/api/status')).setup, true, 'Use an empty installation')
  await request('/api/setup', {
    setupToken,
    name: 'Test Owner',
    email: 'mcp-owner@example.test',
    password: randomUUID(),
    brand: 'Maple Studio',
  })
  const { actor, brands } = await request('/api/me')
  assert.equal(actor.kind, 'person')
  assert.equal(brands[0].role, 'owner')
  const other = await request('/api/tools/create_brand', { name: 'Aspen Books' })
  assert.ok(other.id && other.id !== brands[0].id)
  return { request, ownerId: actor.id, brandId: brands[0].id, otherId: other.id }
}

async function connect(t, origin, enrollment) {
  const { id, name, token } = enrollment
  assert.ok(id && name && token, 'Missing agent credentials')
  const client = new Client({ name: 'brain-live-' + name, version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    requestInit: { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' },
  })
  t.after(() => client.close())
  await client.connect(transport)
  assert.equal(transport.sessionId, undefined)
  const { tools } = await client.listTools()
  assert.ok(
    tools.some((tool) => tool.name === 'get_handoff' && tool.inputSchema.required.includes('brandId')),
  )
  assert.ok(!tools.some((tool) => tool.name === 'decide_review'), 'Only a person may approve')

  async function call(tool, args = {}, expectedError) {
    const reply = await client.callTool({ name: tool, arguments: args })
    const text = reply.content[0]?.text
    if (expectedError) {
      assert.ok(reply.isError && expectedError.test(text), tool + ' should fail with ' + expectedError)
      assert.ok(!reply.structuredContent, 'Denied calls must not return data')
      return
    }
    assert.ok(!reply.isError && typeof text === 'string', tool + ' should succeed')
    const result = JSON.parse(text)
    const structured = Array.isArray(result) ? { result } : result
    assert.ok(isDeepStrictEqual(structured, reply.structuredContent), tool + ' returned inconsistent content')
    return result
  }

  const identity = await call('whoami')
  assert.ok(identity.id === id && identity.name === name && identity.kind === 'agent', 'Wrong MCP identity')
  return { id, call, client }
}

const revision = ({ id, version }) => ({ id, version })
const claim = (task) => ({ ...revision(task), generation: task.generation })

test('live MCP agents hand off work, obtain human approval and recover after revocation', async (t) => {
  const origin = localOrigin()
  const { request, ownerId, brandId, otherId } = await enrollOwner(origin)
  const first = await request('/api/agents', { name: 'Researcher', brandIds: [brandId] })
  const second = await request('/api/agents', { name: 'Writer', brandIds: [brandId, otherId] })
  assert.ok(first.id !== second.id && first.token !== second.token, 'Agents need distinct credentials')
  const [researcher, writer] = await Promise.all([connect(t, origin, first), connect(t, origin, second)])
  const [limited, both] = await Promise.all([researcher.call('list_brands'), writer.call('list_brands')])
  assert.deepEqual(
    limited.map((b) => b.id),
    [brandId],
  )
  assert.deepEqual(both.map((b) => b.id).sort(), [brandId, otherId].sort())
  const other = { brandId: otherId }
  await researcher.call('list_work', other, /Brand unavailable/)
  await researcher.call('create_work', { ...other, title: 'Forbidden' }, /Brand unavailable/)
  assert.deepEqual(await writer.call('list_work', other), [])
  t.diagnostic('Verified concurrent identities and brand-scoped reads and writes')

  const research = (tool, args, error) => researcher.call(tool, { ...args, brandId }, error)
  const write = (tool, args, error) => writer.call(tool, { ...args, brandId }, error)
  const third = await request('/api/agents', { name: 'Strategist', brandIds: [brandId] })
  const lead = await connect(t, origin, third)
  const leadCall = (tool, args, error) => lead.call(tool, { ...args, brandId }, error)
  const plan = await leadCall('create_work', { title: 'Prepare a campaign' })
  const owned = await leadCall('claim_work', revision(plan))
  const [sources, copy] = await Promise.all([
    leadCall('create_work', { title: 'Collect sources', parentId: plan.id, assigneeId: first.id }),
    leadCall('create_work', { title: 'Draft headline', parentId: plan.id, assigneeId: second.id }),
  ])
  const [researchClaim, writerClaim] = await Promise.all([
    research('claim_work', revision(sources)),
    write('claim_work', revision(copy)),
  ])
  await leadCall('update_work', { ...claim(owned), action: 'complete', output: 'Too soon' }, /every child/)
  await Promise.all([
    research('update_work', { ...claim(researchClaim), action: 'complete', output: 'Inventory sheet' }),
    write('update_work', { ...claim(writerClaim), action: 'complete', output: 'Explore the collection' }),
  ])
  assert.equal(
    (await leadCall('update_work', { ...claim(owned), action: 'complete', output: 'Campaign ready' })).status,
    'completed',
  )
  t.diagnostic('Three clients completed a parent and two independently assigned steps in parallel')
  const draft = { title: 'Launch announcement', requestId: randomUUID() }
  const task = await research('create_work', draft)
  assert.equal((await research('create_work', draft)).id, task.id)
  const active = await research('claim_work', revision(task))
  assert.equal(active.claimantId, researcher.id)
  const checkpoint = 'The new collection opens on May 1.'
  const saved = await research('update_work', {
    ...claim(active),
    action: 'checkpoint',
    checkpoint,
    next: 'Write the caption',
  })
  const agents = await research('list_agents')
  const recipient = agents.find((agent) => agent.name === 'Writer')
  assert.equal(recipient.id, writer.id)
  await research('propose_assignment', {
    ...revision(saved),
    to: recipient.id,
    reason: 'Write and submit the caption for approval',
  })
  const [queued] = await write('list_work')
  assert.equal(queued.offer.from, researcher.id)
  assert.equal(queued.offer.to, writer.id)
  await write('respond_to_assignment', {
    ...revision(queued),
    offerId: queued.offer.id,
    decision: 'accept',
  })
  const handoff = await write('get_handoff', { id: task.id })
  assert.equal(handoff.next, 'claim')
  assert.equal(handoff.work.assigneeId, writer.id)
  assert.equal(handoff.work.checkpoint, checkpoint)
  const resumed = await write('claim_work', revision(handoff.work))
  assert.ok(resumed.generation > saved.generation)
  await research('update_work', { ...claim(saved), action: 'renew' }, /changed/)
  t.diagnostic('Accepted an agent-to-agent handoff and fenced the previous claim')

  const output = 'Discover the new collection on May 1.'
  const waiting = await write('update_work', { ...claim(resumed), action: 'request_review', output })
  const pending = await research('get_handoff', { id: task.id })
  assert.equal(pending.next, 'waiting_for_review')
  const [review] = pending.reviews
  assert.equal(review.status, 'waiting')
  assert.equal(review.submittedBy.id, writer.id)
  assert.equal(review.body, output)
  await write('claim_work', revision(waiting), /review/)
  const decision = { ...revision(review), decision: 'approved' }
  await write('decide_review', decision, /not found|unknown tool/i)
  const approved = await request('/api/tools/decide_review', { ...decision, brandId })
  assert.equal(approved.decisions[0].actor.id, ownerId)
  const ready = await write('get_handoff', { id: task.id })
  assert.equal(ready.reviews[0].status, 'approved')
  const final = await write('claim_work', revision(ready.work))
  await write('update_work', { ...claim(final), action: 'complete', output: 'Different draft' }, /sign-off/)
  t.diagnostic('Enforced human review of the exact result')

  await request('/api/agents/' + writer.id, undefined, 'DELETE')
  await assert.rejects(writer.client.listTools(), { code: 401 })
  await assert.rejects(write('update_work', { ...claim(final), action: 'complete' }), { code: 401 })
  const released = await research('get_handoff', { id: task.id })
  assert.equal(released.next, 'claim')
  assert.equal(released.work.claimantId, null)
  assert.ok(released.work.generation > final.generation)
  assert.equal(released.work.output, output)
  const recovered = await research('claim_work', revision(released.work))
  const done = await research('update_work', { ...claim(recovered), action: 'complete' })
  assert.equal(done.status, 'completed')
  assert.equal(done.output, output)
  t.diagnostic('Revoked the active client and finished the approved work through the surviving client')
})
