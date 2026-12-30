import test, { type TestContext } from 'node:test'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Hono } from 'hono'
import { mountMcp } from '../src/server/mcp'
import assert from 'node:assert/strict'
import { hostedTools } from '../src/cloud/agentTools'
import { agentTools } from '../src/server/catalog'
import { buildMcpCatalog, type Installations } from '../src/server/mcpCatalog'
import type { ModuleKey, Tools } from '../src/domain/types'

const catalog = buildMcpCatalog(agentTools)
const all = new Map([
  ['social', { installationId: 's-123', settingsVersion: 4 }],
  ['search', { installationId: 'q-123', settingsVersion: 3 }],
])
const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v))

test('even nine additional modules with 900 operations leave the initial catalog unchanged', async () => {
  const tools: Tools = { ...agentTools }
  const grants = new Map(all)
  for (let n = 0; n < 900; n++) {
    const module = 'example_' + Math.floor(n / 100)
    grants.set(module, { installationId: module, settingsVersion: 1 })
    tools[module + '_action_' + n] = { ...agentTools.get_context, module: module as ModuleKey }
  }
  const large = buildMcpCatalog(tools)
  const initial = large.list()
  assert.deepEqual(initial, catalog.list())
  assert.ok(initial.tools.length <= 14 && size(initial) <= 12288)
  assert.equal(
    initial.tools.filter((t) => t.name === 'search_tools' && t.annotations?.readOnlyHint).length,
    1,
  )
  assert.equal(initial.tools.find((t) => t.name === 'call_tool')?.annotations?.readOnlyHint, false)
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page = large.list(grants, cursor)
    assert.ok(page.tools.length <= 40 && size(page) <= 49152)
    for (const tool of page.tools) {
      assert.ok(!seen.has(tool.name))
      seen.add(tool.name)
    }
    cursor = page.nextCursor
  } while (cursor)
  assert.equal(seen.size, Object.keys(tools).length)
  const found = await large.search(
    { brandId: 'a', module: 'example_8', query: 'example_8_action_890' },
    async () => grants,
  )
  assert.deepEqual(
    found.tools.map((t) => t.name),
    ['example_8_action_890'],
  )
  assert.throws(() => large.list(new Map(), 'gone'), /cursor/)
})

async function scopedClient(t: TestContext, tools: Tools, native = false) {
  const app = new Hono()
  const invoked: string[] = []
  mountMcp(
    app,
    tools,
    async (_req, name) => {
      invoked.push(name)
      return { name }
    },
    async () => {},
    undefined,
    async () => all,
  )
  const client = new Client({ name: 'registry-test', version: '1' })
  t.after(() => client.close())
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://brain.test/mcp'), {
      requestInit: {
        headers: { Authorization: 'Bearer test', ...(native && { 'x-daoco-tool-search': 'off' }) },
      },
      fetch: async (url, init) => app.request(new Request(url, init)),
    }),
  )
  const listed = await client.listTools()
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: { brandId: 'brand', ...args } })
  return { listed, call, invoked, instructions: client.getInstructions() }
}

test('plain language finds the authorized Brain task without a module or a prior review', async (t) => {
  // These operations can be granted independently. Exercise discovery without
  // relying on their implementation, exact description or a live provider.
  const read = { ...agentTools.get_context, description: 'Read' }
  const write = { ...read, write: true, description: 'Write', required: ['requestId'] }
  const tools = {
    ...hostedTools,
    start_brief: write,
    list_my_briefs: read,
    record_signal: write,
    record_work_result: write,
    submit_draft: write,
  }
  const catalog = buildMcpCatalog(tools)
  const search = (query: string, effect = 'write', module = 'brain') =>
    catalog.search({ brandId: 'brand', query, effect, module }, async () => new Map())
  const cases = [
    ['human in the loop', 'get_review_settings', 'read'],
    ['change the approval count', 'prepare_review_settings', 'read'],
    ['lock a Book record', 'prepare_review_settings', 'read'],
    ['start work', 'start_brief'],
    ['create a new brief', 'start_brief'],
    ['write a draft', 'start_brief'],
    ['save my draft', 'update_brief'],
    ['request review', 'update_brief'],
    ['submit my brief for human approval', 'update_brief'],
    ['submit a draft for human approval', 'submit_draft'],
    ['finish my brief', 'update_brief'],
    ['save external research', 'record_signal'],
    ['remember SEO and AEO findings', 'record_signal'],
    ['AI visibility citations', 'record_signal'],
    ['report metrics', 'record_work_result'],
    ['log performance results', 'record_work_result'],
    ['report approved metrics', 'record_result'],
    ['resume work', 'claim_brief'],
    ['resume work', 'list_my_briefs', 'read'],
    ['resume my briefs', 'list_my_briefs', 'read'],
    ['find previous drafts', 'list_my_briefs', 'read'],
    ['get approved copy', 'get_review', 'read'],
  ]
  for (const [query, name, effect] of cases) {
    const page = await search(query, effect)
    assert.equal(page.tools[0]?.name, name, query)
    assert.ok(page.tools.length <= 4 && size(page) <= 8192)
    for (const tool of page.tools) {
      assert.equal(tool.module, 'brain')
      assert.equal(tool.annotations?.readOnlyHint, effect === 'read')
      assert.equal(tool.inputSchema.properties?.brandId, undefined)
    }
  }
  assert.deepEqual((await search('report metrics', 'write', 'social')).tools, [])
  const resume = await catalog.search({ brandId: 'brand', query: 'resume work' }, async () => new Map())
  assert.equal(resume.tools[0].name, 'list_my_briefs')
  assert.deepEqual((await search('save SEO research', 'write', 'search')).tools, [])
  assert.deepEqual(
    (await search('RECORD_RESULT')).tools.map((op) => op.name),
    ['record_result'],
  )
  assert.ok(!(await search('request review', 'read')).tools.some((op) => op.name === 'update_brief'))
  const compact = catalog.list()
  assert.ok(compact.tools.length <= 14 && size(compact) <= 12288)
  for (const native of [false, true]) {
    const { instructions } = await scopedClient(t, tools, native)
    assert.match(instructions!, /start_brief.*list_my_briefs/)
    assert.doesNotMatch(instructions!, /queue|claim_brief/)
    assert.match(instructions!, /update_brief.*complete.*request_review only/)
    assert.match(instructions!, /submit_draft only for an explicit request/)
    assert.match(instructions!, /record_signal.*record_work_result.*record_result/)
    assert.match(instructions!, /separately authorized provider/)
    assert.equal(instructions!.includes('search_tools'), !native)
    assert.equal(instructions!.includes('call_tool'), !native)
  }
})

test('a scoped reporter gets assigned-brand guidance and only its allowed reads and write', async (t) => {
  const { listed, instructions, call, invoked } = await scopedClient(t, {
    list_modules: agentTools.list_modules,
    get_review: agentTools.get_review,
    record_result: { ...agentTools.record_signal, description: 'Record a measurement for an approved post.' },
  })
  assert.match(instructions!, /brandId supplied/)
  assert.doesNotMatch(
    JSON.stringify([listed, instructions]),
    /list_brands|SEO|AI visibility|workflows|submit_social_draft/,
  )
  assert.ok(listed.tools.length <= 14 && size(listed) <= 12288)
  assert.equal(listed.tools.find((tool) => tool.name === 'call_tool')?.annotations?.readOnlyHint, false)
  const found = await call('search_tools', { effect: 'write' })
  assert.deepEqual(
    (found.structuredContent as { tools: Tool[] }).tools.map((tool) => [
      tool.name,
      tool.annotations?.readOnlyHint,
    ]),
    [['record_result', false]],
  )
  assert.equal((await call('call_tool', { name: 'submit_social_draft' })).isError, true)
  assert.equal(
    (await call('call_tool', { name: 'get_review', arguments: { id: 'review' } })).isError,
    undefined,
  )
  assert.deepEqual(invoked, ['get_review'])
})

test('a read-only registry never advertises a write-capable dispatcher or grants a missing operation', async (t) => {
  const { listed, instructions, call, invoked } = await scopedClient(t, {
    list_brands: agentTools.list_brands,
    get_context: agentTools.get_context,
  })
  assert.match(instructions!, /list_brands/)
  assert.doesNotMatch(instructions!, /start_brief|update_brief|request_review|record_signal|record_.*result/)
  assert.ok(listed.tools.some((tool) => tool.name === 'call_tool'))
  assert.ok(listed.tools.every((tool) => tool.annotations?.readOnlyHint))
  assert.deepEqual((await call('search_tools', { effect: 'write' })).structuredContent, { tools: [] })
  assert.equal((await call('call_tool', { name: 'save_record' })).isError, true)
  assert.deepEqual(invoked, [])
  const account = buildMcpCatalog({ whoami: agentTools.whoami })
  assert.equal(account.instructions, undefined)
  assert.deepEqual(
    account.list().tools.map((t) => t.name),
    ['whoami'],
  )
})
