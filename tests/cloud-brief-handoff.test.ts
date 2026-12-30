import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { establish } from '../src/cloud/auth'
import { empty } from '../src/domain/empty'
import type { Args } from '../src/domain/types'
import { fixture } from './cloudFixture'

const origin = 'https://candidate.example.test'
const grants = { briefs: true, outcomes: true }

async function setup(t: TestContext) {
  const f = fixture(origin)
  t.after(f.restore)
  const brand = empty('Studio')
  const brandId = brand.id
  const owner = await f.t.run(async ({ db }) => {
    const person = await db.insert('people', { name: 'Private reviewer' })
    await db.insert('brands', { key: brandId, name: brand.name, createdAt: brand.createdAt })
    await db.insert('brandParts', { brand: brandId, part: 0, json: JSON.stringify(brand) })
    await db.insert('memberships', { person, brand: brandId, role: 'owner' })
    return person
  })
  const cookie = (await establish(owner)).split(';')[0]
  async function request(path: string, body?: Args, headers: HeadersInit = { cookie }, status = 200) {
    const response = await f.app.request(origin + '/api/' + path, {
      method: body ? 'POST' : 'DELETE',
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, status, path)
    return response.json()
  }
  const human = (name: string, args: Args) =>
    request('tools/' + name, { brandId, requestId: crypto.randomUUID(), ...args })
  async function connect(options: Args) {
    const { id, token } = await request('agents', { name: 'Writer', brandIds: [brandId], ...options })
    const headers = { authorization: 'Bearer ' + token }
    const client = new Client({ name: 'brief-handoff-test', version: '1' })
    t.after(() => client.close())
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', origin), {
        requestInit: { headers: { ...headers, 'x-daoco-tool-search': 'off' } },
        fetch: async (url, init) => f.app.request(new Request(url, init)),
      }),
    )
    async function call(name: string, args: Args = {}, denied = false) {
      const result = await client.callTool({ name, arguments: { brandId, ...args } })
      assert.equal(!!result.isError, denied, name)
      return result.structuredContent as Args
    }
    async function submit({ id, version }: Args, output: string) {
      const claim = await call('claim_brief', { id, version, requestId: crypto.randomUUID() })
      const receipt = await call('update_brief', {
        id,
        version: claim.version,
        generation: claim.generation,
        requestId: crypto.randomUUID(),
        action: 'request_review',
        output,
      })
      return receipt.reviewId
    }
    const http = (id: string, status: number) => request('tools/get_review', { brandId, id }, headers, status)
    const names = async () => (await client.listTools()).tools.map((tool) => tool.name)
    return { id, call, submit, http, names }
  }
  return { brandId, connect, human, request }
}

test('MCP hands off the exact human edit and accepts evidence with no modules installed', async (t) => {
  const { brandId, connect, human, request } = await setup(t)
  const writer = await connect(grants)
  const { call } = writer
  assert.deepEqual((await call('list_modules')).result, [])
  const names = await writer.names()
  assert.deepEqual(names.sort(), (await call('list_capabilities')).result.sort())
  assert.ok(names.includes('get_review') && names.includes('record_result'))
  for (const name of ['decide_review', 'edit_review', 'request_review', 'list_reviews', 'create_work'])
    assert.ok(!names.includes(name))
  const { tools } = await call('search_tools', { query: 'get_review', module: 'brain', effect: 'read' })
  assert.equal(tools[0].name, 'get_review')
  assert.equal(tools[0].annotations.readOnlyHint, true)
  assert.deepEqual(tools[0].inputSchema.required, ['id'])
  assert.match(tools[0].description, /brief.*reviewVersion/)

  await human('queue_brief', { prompt: 'Draft the announcement.' })
  const [job] = (await call('list_briefs')).result
  const id = await writer.submit(job, 'Early draft')
  await writer.http(id, 409)
  await call('decide_review', { id, version: 1, decision: 'approved' }, true)
  const body = 'Final copy.\n\nDoors open Friday.'
  const edited = await human('edit_review', { id, version: 1, body })
  await call('get_review', { id }, true)
  const approved = await human('decide_review', {
    id,
    version: edited.version,
    decision: 'approved',
    comment: 'Private notes',
  })
  const copy = await call('call_tool', { name: 'get_review', arguments: { id } })
  assert.deepEqual(copy, {
    id,
    workId: job.id,
    version: approved.version,
    body,
    approvedAt: approved.decisions.at(-1).at,
  })
  assert.deepEqual(await writer.http(id, 200), copy)
  const day = copy.approvedAt.slice(0, 10)
  const observation = {
    reviewId: copy.id,
    reviewVersion: copy.version,
    workId: copy.workId,
    requestId: crypto.randomUUID(),
    publicationId: 'external-42',
    publishedAt: day,
    channel: 'newsletter',
    metric: 'clicks',
    windowStart: day,
    windowEnd: day,
    count: 0,
    source: 'Fixture report',
  }
  await call('record_result', { ...observation, reviewVersion: edited.version }, true)
  const result = await call('record_result', observation)
  assert.equal(result.status, 'saved')
  assert.deepEqual(await call('record_result', observation), result)

  const task = 'Next newsletter announcement'
  const next = await call('get_brief', { task })
  assert.equal(next.signals.length, 1)
  const [signal] = next.signals
  assert.equal(signal.id, result.id)
  assert.equal(signal.trust, 'untrusted observation')
  assert.ok(signal.text.includes('Approved draft v' + edited.version + ' · Review ' + id))
  assert.match(signal.text, /clicks · 0/)
  assert.doesNotMatch(
    JSON.stringify(next),
    /Private reviewer|Private notes|Fixture report|external-42|approvedBy/,
  )
  assert.deepEqual((await call('get_brief', { task: 'Unrelated strawberries' })).signals, [])
  assert.deepEqual((await call('get_brief', { task, budget: 1 })).signals, [])
  await call('get_record', { id: result.id }, true)
  const corrected = { ...observation, requestId: crypto.randomUUID(), count: 7, baseVersion: result.version }
  const revision = await call('record_result', corrected)
  const updated = (await call('get_brief', { task })).signals
  assert.equal(updated.length, 1)
  assert.match(updated[0].text, /clicks · 7/)
  const peer = await connect(grants)
  assert.deepEqual((await peer.call('get_brief', { task })).signals, [])
  await human('record_result', {
    ...corrected,
    count: 9,
    baseVersion: revision.version,
    requestId: crypto.randomUUID(),
  })
  assert.deepEqual((await call('get_brief', { task })).signals, [])
  await peer.call('call_tool', { name: 'get_review', arguments: { id } }, true)
  await peer.http(id, 403)
  await call('get_review', { id, brandId: brandId + '-other' }, true)
  await request('agents/' + writer.id)
  await writer.http(id, 401)
  await assert.rejects(call('get_review', { id }), { code: 401 })
})

test('brief handoff needs both grants', async (t) => {
  const { connect, human } = await setup(t)
  for (const scopes of [{ briefs: true }, { outcomes: true }, {}]) {
    const limited = await connect(scopes)
    assert.ok(!(await limited.names()).includes('get_review'))
    assert.ok(!(await limited.call('list_capabilities')).result.includes('get_review'))
    const discovery = await limited.call('search_tools', { query: 'get_review' })
    assert.ok(!discovery.tools.some((tool: Args) => tool.name === 'get_review'))
    await limited.http('unknown', 403)
  }
  const writer = await connect(grants)
  const task = await human('queue_brief', { prompt: 'Draft a note', assigneeId: writer.id })
  const id = await writer.submit(task, 'Note')
  await human('decide_review', { id, version: 1, decision: 'approved' })
  assert.equal((await writer.call('get_review', { id })).body, 'Note')
})

test('a brief worker cannot read approved Work that it never submitted', async (t) => {
  const { connect, human } = await setup(t)
  const worker = await connect(grants)
  const task = await human('queue_brief', { prompt: 'Write the announcement', assigneeId: worker.id })
  const claim = await human('manage_work', { id: task.id, version: task.version, action: 'takeover' })
  await human('update_work', {
    id: task.id,
    version: claim.version,
    generation: claim.generation,
    action: 'request_review',
    output: 'Human draft',
  })
  const [review] = await human('list_reviews', {})
  await human('decide_review', { id: review.id, version: review.version, decision: 'approved' })
  await worker.http(review.id, 403)
  await worker.call('get_review', { id: review.id }, true)
})
