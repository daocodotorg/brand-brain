import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { establish, gateway } from '../src/cloud/auth'
import { empty } from '../src/domain/empty'
import type { Args, Brand } from '../src/domain/types'
import { fixture } from './cloudFixture'

export const origin = 'https://candidate.example.test'
export const bearer = (token: string) => ({ authorization: 'Bearer ' + token })

export async function fixtureClient(
  t: TestContext,
  f: ReturnType<typeof fixture>,
  url: string,
  token: string,
  native = false,
) {
  const sdk = new Client({ name: 'hosted-agent-test', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', url), {
    requestInit: { headers: { ...bearer(token), ...(native && { 'x-daoco-tool-search': 'off' }) } },
    fetch: async (url, init) => f.app.request(new Request(url, init)),
  })
  t.after(() => sdk.close())
  await sdk.connect(transport)
  return sdk
}

export async function setup(t: TestContext) {
  const f = fixture(origin)
  t.after(f.restore)
  const brand = empty('Roastery')
  const brandId = brand.id
  const other = empty('Other brand')
  const { person, membership } = await f.t.run(async ({ db }) => {
    const person = await db.insert('people', { name: 'Private owner', email: 'private@example.test' })
    for (const b of [brand, other]) {
      await db.insert('brands', { key: b.id, name: b.name, createdAt: b.createdAt })
      await db.insert('brandParts', { brand: b.id, part: 0, json: JSON.stringify(b) })
    }
    await db.insert('memberships', { person, brand: other.id, role: 'owner' })
    const membership = await db.insert('memberships', { person, brand: brandId, role: 'owner' })
    return { person, membership }
  })
  const cookie = (await establish(person)).split(';')[0]
  async function request(path: string, body: unknown, headers = {}, status = 200, method = 'POST') {
    const res = await f.app.request(origin + path, {
      method,
      headers: { origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
    assert.equal(res.status, status, path + ' expected ' + status + ' received ' + res.status)
    assert.match(res.headers.get('cache-control') ?? '', /no-store/, path + status)
    if (status === 405) return
    return res.json()
  }
  const issue = (options = {}, status = 200, headers = {}) =>
    request(
      '/api/agents',
      { name: 'Reader', brandIds: [brandId], ...options },
      { cookie, ...headers },
      status,
    )
  const tool = (token: string, name: string, args: Args, status = 200) =>
    request('/api/tools/' + name, args, bearer(token), status)
  const human = (name: string, args: Args) =>
    request('/api/tools/' + name, { requestId: crypto.randomUUID(), brandId, ...args }, { cookie })
  const state = async (): Promise<Brand> => (await gateway('view', { person, brandId })).brand
  const client = (token: string, native = false) => fixtureClient(t, f, origin, token, native)
  const role = (role: 'owner' | 'editor' | 'viewer') => f.t.run(({ db }) => db.patch(membership, { role }))
  return { f, cookie, role, brandId, other: other.id, request, issue, tool, human, state, client }
}

export async function call(client: Client, name: string, args: Args = {}, denied = false) {
  const reply = await client.callTool({ name, arguments: args })
  assert.equal(!!reply.isError, denied, name + (reply.isError ? ' ' + JSON.stringify(reply.content) : ''))
  return reply.structuredContent as Args
}
