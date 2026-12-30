import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import { check, type Args, type Tool } from '../src/domain/types'
import { mountMcp } from '../src/server/mcp'

const endpoint = new URL('http://brain.test/mcp')

function setup(t: TestContext) {
  const app = new Hono()
  const grants = new Map([
    ['Bearer first', 'A'],
    ['Bearer second', 'B'],
  ])
  const calls: Args[] = []
  const base: Tool = {
    description: 'Read account',
    write: false,
    fields: {},
    run: () => assert.fail('The transport must dispatch through invoke'),
  }
  mountMcp(
    app,
    {
      whoami: base,
      list_brands: base,
      create_brand: { ...base, write: true, fields: { name: 'Name' }, required: ['name'] },
      save_record: {
        ...base,
        write: true,
        required: ['title'],
        fields: {
          title: 'Title',
          version: 'number: Revision',
          tags: 'array:Tags',
          active: 'boolean: Active',
        },
      },
    },
    async (req, name, args) => {
      const brandId = grants.get(req.headers.get('authorization')!)
      calls.push(args)
      if (name === 'list_brands') return [{ id: brandId }]
      if (name === 'whoami') throw new Error('Database connection details')
      check(args.brandId === brandId, 'Brand unavailable', 403)
      return { name, args }
    },
    async (req) => {
      check(grants.has(req.headers.get('authorization')!), 'Unauthorized', 401)
    },
  )

  async function connect(token: string) {
    const client = new Client({ name: 'brain-test', version: '1' })
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
      fetch: async (url, init) => app.request(new Request(url, init)),
    })
    t.after(() => client.close())
    await client.connect(transport)
    assert.equal(transport.sessionId, undefined)
    return client
  }
  return { app, connect, grants, calls }
}

test('Streamable HTTP initializes without a session and advertises typed fields and brand scope', async (t) => {
  const client = await setup(t).connect('first')
  const { tools } = await client.listTools()
  const schemas = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema]))
  for (const name of ['whoami', 'list_brands', 'create_brand']) {
    assert.ok(schemas[name])
    assert.equal(schemas[name].properties?.brandId, undefined)
  }
  assert.deepEqual(schemas.create_brand.required, ['name'])
  assert.deepEqual(schemas.save_record.required?.sort(), ['brandId', 'title'])
  const fields = schemas.save_record.properties as Args
  assert.equal(fields.version.type, 'number')
  assert.equal(fields.version.description, 'Revision')
  assert.equal(fields.tags.type, 'array')
  assert.equal(fields.tags.items.type, 'string')
  assert.equal(fields.active.type, 'boolean')
  assert.equal(fields.requestId.type, 'string')
  const reply = await client.callTool({ name: 'list_brands' })
  assert.deepEqual(reply.structuredContent, { result: [{ id: 'A' }] })
  assert.deepEqual(reply.content, [{ type: 'text', text: '[{"id":"A"}]' }])
})

test('isolates simultaneous clients, passes arguments unchanged and rechecks credentials', async (t) => {
  const { connect, grants } = setup(t)
  const [first, second] = await Promise.all([connect('first'), connect('second')])
  const save = (client: Client, brandId: string) => {
    const args = { brandId, title: 'Test', tags: ['voice'], active: false, version: 1, requestId: 'x' }
    return client.callTool({ name: 'save_record', arguments: args }).then((reply) => {
      assert.deepEqual(reply.structuredContent, { name: 'save_record', args })
    })
  }
  await Promise.all([save(first, 'A'), save(second, 'B')])
  const denied = await first.callTool({ name: 'save_record', arguments: { brandId: 'B', title: 'Test' } })
  assert.equal(denied.isError, true)
  assert.deepEqual(denied.content, [{ type: 'text', text: 'Brand unavailable' }])
  const failure = await first.callTool({ name: 'whoami' })
  assert.equal(failure.isError, true)
  assert.deepEqual(failure.content, [{ type: 'text', text: 'Internal tool error' }])
  grants.delete('Bearer first')
  await assert.rejects(first.listTools(), { code: 401 })
  await save(second, 'B')
})

test('fails before invoking unknown tools or invalid brand, field and required arguments', async (t) => {
  const { connect, calls } = setup(t)
  const client = await connect('first')
  for (const args of [
    { title: 'Test' },
    { brandId: ' ', title: 'Test' },
    { brandId: 'A' },
    { brandId: 'A', title: 'Test', version: '1' },
    { brandId: 'A', title: 'Test', tags: [42] },
  ]) {
    const reply = await client.callTool({ name: 'save_record', arguments: args })
    assert.equal(reply.isError, true)
  }
  assert.equal((await client.callTool({ name: 'missing' })).isError, true)
  assert.equal(calls.length, 0)
})

test('requires authentication before parsing, rejects foreign origins and declines SSE', async (t) => {
  const { app } = setup(t)
  const denied = await app.request(endpoint.href, { method: 'POST', body: 'bad JSON' })
  assert.equal(denied.status, 401)
  assert.equal(denied.headers.get('www-authenticate'), 'Bearer')
  const owner = await app.request(endpoint.href, {
    method: 'POST',
    headers: { Authorization: '', Cookie: 'brain=owner' },
  })
  assert.equal(owner.status, 401)
  const foreign = await app.request(endpoint.href, {
    method: 'POST',
    headers: { Authorization: 'Bearer first', Origin: 'http://other.test' },
  })
  assert.equal(foreign.status, 403)
  const get = await app.request(endpoint.href)
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
})

test('handles malformed JSON and one-way notifications through the SDK', async (t) => {
  const { app } = setup(t)
  const post = (body: string) =>
    app.request(endpoint.href, {
      method: 'POST',
      body,
      headers: {
        Authorization: 'Bearer first',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
    })
  const malformed = await post('{')
  assert.equal(malformed.status, 400)
  assert.equal((await malformed.json()).error.code, -32700)
  const notification = await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  assert.equal(notification.status, 202)
  assert.equal(await notification.text(), '')
})

const { run } = await import(new URL('../scripts/brain.mjs', import.meta.url).href)
const env = { BRAIN_URL: endpoint.origin, BRAIN_SETUP_TOKEN: 'setup', BRAIN_PASSWORD: 'password' }
const bootstrap = ['bootstrap', 'Owner', 'owner@example.test', 'Acme', 'Writer']

test('CLI uses the setup session exactly for brand discovery and scoped token issuance', async () => {
  const app = new Hono()
  app.post('/api/setup', async (c) => {
    assert.equal(c.req.header('authorization'), undefined)
    assert.deepEqual(await c.req.json(), {
      setupToken: 'setup',
      name: 'Owner',
      email: 'owner@example.test',
      password: 'password',
      brand: 'Acme',
    })
    c.header('Set-Cookie', 'session=owner; HttpOnly; Path=/')
    return c.json({ ok: true })
  })
  app.get('/api/me', (c) => {
    assert.equal(c.req.header('cookie'), 'session=owner')
    return c.json({
      brands: [
        { name: 'Other', id: 'B' },
        { name: 'Acme', id: 'A' },
      ],
    })
  })
  app.post('/api/agents', async (c) => {
    assert.equal(c.req.header('cookie'), 'session=owner')
    assert.deepEqual(await c.req.json(), { name: 'Writer', brandIds: ['A'] })
    return c.json({ id: 'agent', name: 'Writer', token: 'agent-token' })
  })
  app.post('/api/tools/create_work', async (c) => {
    assert.equal(c.req.header('cookie'), undefined)
    assert.equal(c.req.header('authorization'), 'Bearer agent-token')
    return c.json(await c.req.json())
  })
  app.post('/api/tools/unknown', (c) => c.json({ error: 'No such tool' }, 404))
  const request = (url: URL, init: RequestInit) => app.request(new Request(url, init))
  const token = await run(bootstrap, env, request)
  assert.equal(token, 'agent-token')
  const agent = { ...env, BRAIN_TOKEN: token }
  const args = { brandId: 'A', title: 'Brief', dependsOn: ['id'] }
  const result = await run(['create_work', JSON.stringify(args)], agent, request)
  assert.deepEqual(JSON.parse(result), args)
  await assert.rejects(run(['unknown'], agent, request), /HTTP 404: No such tool/)
  await assert.rejects(run(['create_work', '[]'], agent, request), /JSON object/)
})

test('CLI refuses ambiguous setup grants', async () => {
  const app = new Hono()
  app.post('/api/setup', (c) => c.body(null, 204, { 'Set-Cookie': 'session=owner; HttpOnly' }))
  app.get('/api/me', (c) =>
    c.json({
      brands: [
        { id: 'A', name: 'Acme' },
        { id: 'B', name: 'Acme' },
      ],
    }),
  )
  const request = (url: URL, init: RequestInit) => app.request(new Request(url, init))
  await assert.rejects(run(bootstrap, env, request), /uniquely identify/)
})

test('CLI can enroll another agent for explicit brand IDs with an existing owner login', async () => {
  const app = new Hono()
  app.post('/api/login', async (c) => {
    assert.deepEqual(await c.req.json(), { email: 'owner@example.test', password: 'password' })
    assert.equal(c.req.header('authorization'), undefined)
    c.header('Set-Cookie', 'session=owner; HttpOnly')
    return c.json({ ok: true })
  })
  app.post('/api/agents', async (c) => {
    assert.equal(c.req.header('cookie'), 'session=owner')
    assert.deepEqual(await c.req.json(), { name: 'Editor', brandIds: ['A', 'B'] })
    return c.json({ id: 'agent-2', name: 'Editor', token: 'another-token' })
  })
  const request = (url: URL, init: RequestInit) => app.request(new Request(url, init))
  const args = ['mint', 'owner@example.test', 'Editor', 'A', 'B']
  assert.equal(await run(args, { ...env, BRAIN_TOKEN: 'other-agent' }, request), 'another-token')
  await assert.rejects(run(args.slice(0, 3), env, request), /BRAND_ID/)
})
