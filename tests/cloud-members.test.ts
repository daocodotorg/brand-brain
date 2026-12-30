import assert from 'node:assert/strict'
import test from 'node:test'
import { establish } from '../src/cloud/auth'
import { fixture } from './cloudFixture'
import { origin, setup } from './cloudMcpFixture'
import { includedStorage } from '../src/domain/storage'

test('the web roster supplies members to reviewer settings and reserves login emails for brand owners', async (t) => {
  const origin = 'https://candidate.example.test'
  const f = fixture(origin)
  t.after(f.restore)
  const brand = crypto.randomUUID()
  const { owner, editor, viewer, outsider } = await f.t.run(async ({ db }) => {
    const other = crypto.randomUUID()
    for (const key of [brand, other]) {
      await db.insert('brands', { key, name: 'Coffee', createdAt: new Date().toISOString() })
    }
    const owner = await db.insert('people', { name: 'Alex', email: 'alex@example.test' })
    const editor = await db.insert('people', { name: 'Maya', email: 'maya@example.test' })
    const viewer = await db.insert('people', { name: 'Sam' })
    const outsider = await db.insert('people', { name: 'Jo', email: 'jo@example.test' })
    await db.insert('memberships', { brand, person: owner, role: 'owner' })
    await db.insert('memberships', { brand, person: editor, role: 'editor' })
    await db.insert('memberships', { brand, person: viewer, role: 'viewer' })
    await db.insert('memberships', { brand: other, person: outsider, role: 'owner' })
    return { owner, editor, viewer, outsider }
  })

  async function roster(person: string, status = 200) {
    const cookie = (await establish(person)).split(';')[0]
    const response = await f.app.request(origin + '/api/members/' + brand, { headers: { cookie } })
    assert.equal(response.status, status)
    assert.match(response.headers.get('cache-control') ?? '', /no-store/)
    return response.json()
  }

  const members = [
    { id: owner, name: 'Alex', role: 'owner' },
    { id: editor, name: 'Maya', role: 'editor' },
    { id: viewer, name: 'Sam', role: 'viewer' },
  ]
  assert.deepEqual(await roster(owner), {
    members: [
      { ...members[0], email: 'alex@example.test' },
      { ...members[1], email: 'maya@example.test' },
      { ...members[2], email: null },
    ],
  })
  assert.deepEqual(await roster(editor), { members })
  assert.deepEqual(await roster(viewer), { members })
  assert.deepEqual(await roster(outsider, 403), { error: 'Brand unavailable' })
})

test('owners can remove members from one brand without affecting their other sessions or brands', async (t) => {
  const { f, brandId, other, cookie, human, state } = await setup(t)
  const { owner, editor, viewer, outsider } = await f.t.run(async ({ db }) => {
    const owner = (await db.query('people').unique())!._id
    const editor = await db.insert('people', { name: 'Maya' })
    const viewer = await db.insert('people', { name: 'Sam' })
    const outsider = await db.insert('people', { name: 'Jo' })
    await db.insert('memberships', { brand: brandId, person: editor, role: 'editor' })
    await db.insert('memberships', { brand: brandId, person: viewer, role: 'viewer' })
    await db.insert('memberships', { brand: other, person: editor, role: 'owner' })
    await db.insert('memberships', { brand: other, person: outsider, role: 'viewer' })
    return { owner, editor, viewer, outsider }
  })
  const session = (await establish(editor)).split(';')[0]
  const remove = async (target: string, status: number, actor = cookie, headers = {}) => {
    const res = await f.app.request(origin + '/api/members/' + brandId + '/' + target, {
      method: 'DELETE',
      headers: { origin, cookie: actor, ...headers },
    })
    assert.equal(res.status, status)
    return res.json()
  }
  await remove(editor, 401, '')
  await remove(editor, 403, cookie, { authorization: 'Bearer agent' })
  await remove(editor, 403, cookie, { origin: 'https://other.example.test' })
  await remove(viewer, 403, session)
  await remove(owner, 404)
  await remove(outsider, 404)
  await remove('unavailable', 404)
  const { id, version } = await human('create_work', { title: 'An open task' })
  const claim = await f.app.request(origin + '/api/tools/claim_work', {
    method: 'POST',
    headers: { origin, cookie: session, 'Content-Type': 'application/json' },
    body: JSON.stringify({ brandId, id, version, requestId: crypto.randomUUID() }),
  })
  assert.equal(claim.status, 200)
  assert.equal((await state()).work[0].claimantId, editor)
  assert.deepEqual(await remove(editor, 200), { ok: true })
  await remove(editor, 404)
  const updated = await state()
  assert.equal(updated.events[0].action, 'member.removed')
  assert.equal(updated.work[0].status, 'open')
  assert.equal(updated.work[0].claimantId, null)
  const read = (id: string, cookie: string) =>
    f.app.request(origin + '/api/brands/' + id, { headers: { cookie } })
  assert.equal((await read(brandId, session)).status, 403)
  assert.equal((await read(other, session)).status, 200)

  // A full workspace can no longer record an event, but the membership still goes away.
  const viewerSession = (await establish(viewer)).split(';')[0]
  await f.t.run(async ({ db }) => {
    const row = await db
      .query('brandParts')
      .withIndex('part', (q) => q.eq('brand', brandId))
      .unique()
    const book = JSON.parse(row!.json)
    book.assets.push({ id: 'occupied', size: includedStorage })
    await db.patch(row!._id, { json: JSON.stringify(book) })
  })
  assert.match((await remove(viewer, 200)).warning, /Access removed/)
  assert.equal((await read(brandId, viewerSession)).status, 403)
})
