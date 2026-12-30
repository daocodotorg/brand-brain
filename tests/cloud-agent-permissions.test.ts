import assert from 'node:assert/strict'
import { test } from 'node:test'
import { empty } from '../src/domain/empty'
import { setup, bearer, call } from './cloudMcpFixture'

test('permission changes affect just one live credential, without replacing its token', async (t) => {
  const { cookie, brandId, other, issue, tool, request, role, state } = await setup(t)
  const reader = await issue()
  const duplicate = await issue()
  const url = '/api/agents/' + reader.id + '/permissions'
  const get = () => request(url, { brandId }, { cookie })
  const { grant, version } = await get()
  const initial = (await state()).agents.find((a) => a.id === reader.id)!
  assert.equal(grant.independent, false)
  const full = { ...grant, name: 'Editor', briefs: true, outcomes: true, independent: true, media: true }
  const body = { brandId, update: { version, grant: full } }
  await request(url, { brandId: other }, { cookie }, 404)
  await request(url, body, { cookie, ...bearer(reader.token) }, 403)
  await role('editor')
  await request(url, body, { cookie }, 403)
  await role('owner')
  await request(url, { brandId, update: { version, grant: { ...full, briefs: false } } }, { cookie }, 400)
  await tool(reader.token, 'list_briefs', { brandId }, 403)
  await request(url, body, { cookie })
  await request(url, body, { cookie }, 409)
  const current = await state()
  const changed = current.agents.find((a) => a.id === reader.id)!
  assert.equal(changed.expires, initial.expires)
  assert.equal(changed.name, 'Editor')
  assert.ok(changed.access?.independent)
  assert.equal(current.events[0].action, 'agent.permissions')
  assert.equal(current.agents.find((a) => a.id === duplicate.id)?.name, 'Reader')
  await tool(reader.token, 'list_briefs', { brandId })
  await tool(duplicate.token, 'list_briefs', { brandId }, 403)
  const next = await get()
  await request(url, { brandId, update: { version: next.version, grant } }, { cookie })
  await tool(reader.token, 'list_briefs', { brandId }, 403)
  await tool(reader.token, 'get_context', { brandId })
})

test('OAuth edits allow narrowing only and other owners cannot change a connection', async (t) => {
  const { cookie, brandId, issue, request, f } = await setup(t)
  const { id } = await issue({ briefs: true })
  const url = '/api/agents/' + id + '/permissions'
  const get = () => request(url, { brandId }, { cookie })
  await f.t.run(async ({ db }) => {
    const row = await db.query('agents').first()
    await db.patch(row!._id, {
      oauth: {
        client: 'fixture',
        resource: 'fixture',
        accessExpires: Date.now() + 60000,
        refreshHash: 'secret',
      },
    })
  })
  const { grant, version, oauth } = await get()
  assert.ok(oauth && grant.briefs)
  assert.ok(!version.includes('secret'))
  const body = { brandId, update: { version, grant: { ...grant, briefs: false } } }
  await request(url, body, { cookie })
  await request('/api/agents/' + id + '/rotate', { brandId }, { cookie }, 403)
  const narrowed = await get()
  assert.equal(narrowed.grant.briefs, false)
  await request(url, { brandId, update: { version: narrowed.version, grant } }, { cookie }, 403)
  await f.t.run(async ({ db }) => {
    const row = await db.query('agents').first()
    const person = await db.insert('people', { name: 'Second', email: 'second@example.test' })
    await db.insert('memberships', { person, brand: brandId, role: 'owner' })
    await db.patch(row!._id, { person })
  })
  await request(url, { brandId }, { cookie }, 403)
})

test('one bearer supports multiple brands, independent edits, rotation and full revocation', async (t) => {
  const { f, request, cookie, brandId, other, issue, tool, client } = await setup(t)
  const third = empty('Roastery North')
  const fourth = empty('Travel')
  const owner = await f.t.run(async ({ db }) => {
    const member = await db.query('memberships').first()
    for (const b of [third, fourth]) {
      await db.insert('brands', { key: b.id, name: b.name, createdAt: b.createdAt })
      await db.insert('brandParts', { brand: b.id, part: 0, json: JSON.stringify(b) })
      await db.insert('memberships', { person: member!.person, brand: b.id, role: 'owner' })
    }
    return member!.person
  })
  const a = { brandId: other, access: 'proposals' }
  const b = { brandId: third.id, access: 'brain' }
  await issue({ additionalBrands: [a, a] }, 400)
  await issue({ additionalBrands: [a, { ...b, brandId }] }, 400)
  await issue({ additionalBrands: [a, { ...b, brandId: 'unknown' }] }, 403)
  const { id, token } = await issue({ additionalBrands: [a, b] })
  const asAgent = await client(token)
  const list = async (raw: string) => await tool(raw, 'list_brands', {})
  const original = await list(token)
  assert.deepEqual(
    original.map((g: any) => g.access),
    ['book', 'proposals', 'brain'],
  )
  const discovery = async (key: string) =>
    (await call(asAgent, 'search_tools', { brandId: key, query: 'submit_draft' })).tools
  assert.equal((await discovery(brandId)).length, 0)
  assert.equal((await discovery(other))[0].name, 'submit_draft')
  await tool(token, 'list_briefs', { brandId: third.id })
  await tool(token, 'list_briefs', { brandId: other }, 403)
  const url = '/api/agents/' + original[2].agentId
  const snapshot = await request(url + '/permissions', { brandId: third.id }, { cookie })
  assert.equal(snapshot.brandId, brandId)
  const grant = {
    ...snapshot.grant,
    additionalBrands: [
      { ...b, access: 'book' },
      { brandId: fourth.id, access: 'brain' },
    ],
  }
  await request(
    url + '/permissions',
    { brandId: third.id, update: { version: snapshot.version, grant } },
    { cookie },
  )
  const current = await list(token)
  assert.deepEqual(
    current.map((g: any) => g.id),
    [brandId, third.id, fourth.id],
  )
  assert.equal(current[1].agentId, original[2].agentId)
  await tool(token, 'get_context', { brandId: other }, 403)
  await tool(token, 'list_briefs', { brandId: third.id }, 403)
  await tool(token, 'list_briefs', { brandId: fourth.id })
  const rotate = (headers: object, status = 200) =>
    request(url + '/rotate', { brandId: third.id }, headers, status)
  await rotate(bearer(token), 403)
  const before = await f.t.run(({ db }) => db.query('agents').collect())
  const { token: fresh } = await rotate({ cookie })
  assert.match(fresh, /^dbb_[\w-]{43}$/)
  assert.notEqual(fresh, token)
  await tool(token, 'list_brands', {}, 401)
  assert.deepEqual(await list(fresh), current)
  await tool(fresh, 'list_briefs', { brandId: fourth.id })
  const after = await f.t.run(({ db }) => db.query('agents').collect())
  assert.deepEqual(
    after.map((r) => [r._id, r.expires]),
    before.map((r) => [r._id, r.expires]),
  )
  assert.ok(!JSON.stringify(after).includes(fresh))
  await f.t.run(async ({ db }) => {
    const membership = await db
      .query('memberships')
      .withIndex('member', (q) => q.eq('person', owner).eq('brand', fourth.id))
      .unique()
    await db.patch(membership!._id, { role: 'viewer' })
  })
  await tool(fresh, 'list_brands', {}, 401)
  await request(url, undefined, { cookie }, 200, 'DELETE')
  assert.equal((await f.t.run(({ db }) => db.query('agents').collect())).length, 0)
  assert.equal(id, original[0].agentId)
})
