import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './cloudFixture'
import { gateway, digest } from '../src/cloud/auth'
import { empty } from '../src/domain/empty'
import { includedStorage } from '../src/domain/storage'

test('Hosted on Convex verifies owners, members, email and OAuth, then checks viewer permissions', async (t) => {
  const origin = 'https://candidate.example.test'
  const f = fixture(origin)
  t.after(f.restore)
  assert.equal((await f.t.fetch('/gateway', { method: 'POST', body: '{}' })).status, 401)
  async function req(
    path: string,
    body?: any,
    cookie = '',
    status = 200,
    headers: Record<string, string> = {},
  ) {
    const result = await f.app.request(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        origin,
        cookie,
        ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body instanceof FormData ? body : JSON.stringify(body),
    })
    assert.equal(result.status, status, path.split('?')[0] + ' ' + result.status)
    return result
  }
  const cookie = (r: Response) =>
    r.headers
      .getSetCookie()
      .find((v) => v.startsWith('brain_hosted='))!
      .split(';')[0]
  const email = 'owner@example.test'
  const invite = await f.ownerInvite(email)
  const owner = { purpose: 'owner', email, invite }
  await req('hosted/code', { ...owner, email: 'other@example.test' }, '', 403)
  await req('hosted/code', owner)
  const code = f.codes.get(email)
  assert.ok(code)
  await req('hosted/verify', { ...owner, code: code === '00000000' ? '11111111' : '00000000' }, '', 401)
  const { proof } = await (await req('hosted/verify', { ...owner, code })).json()
  await req('hosted/verify', { ...owner, code }, '', 401)
  const data = new FormData()
  for (const [field, value] of Object.entries({ email, name: 'Owner', brand: 'Fieldwork', proof }))
    data.set(field, value)
  const enroll = (status: number) =>
    req('hosted/enroll', data, '', status, { Authorization: 'Invite ' + invite })
  const created = await enroll(201)
  const auth = cookie(created)
  const brandId = (await created.json()).brand.id
  await enroll(401)
  assert.equal((await (await req('me', undefined, auth)).json()).brands[0].role, 'owner')
  await req('brands/unrelated', undefined, auth, 403)
  const tool = async (name: string, args: any = {}, session = auth, status = 200) =>
    (await req('tools/' + name, { brandId, requestId: crypto.randomUUID(), ...args }, session, status)).json()
  const draft = { requestId: crypto.randomUUID(), title: 'Coffee', body: 'Monday coffee ships at noon.' }
  const review = await tool('request_review', draft)
  assert.equal((await tool('request_review', draft)).id, review.id)
  const task = await tool('create_work', { title: 'Test task' })
  assert.deepEqual(await tool('list_modules'), [])
  const { brand: state, contentUsage } = await (await req('brands/' + brandId, undefined, auth)).json()
  const { documentBytes, moduleBytes } = await f.t.run(async ({ db }) => {
    const parts = await db
      .query('brandParts')
      .withIndex('part', (q) => q.eq('brand', brandId))
      .collect()
    const modules = await db
      .query('moduleInstallations')
      .withIndex('by_brand_module', (q) => q.eq('brandId', brandId))
      .collect()
    return {
      documentBytes: Buffer.byteLength(parts.map((part) => part.json).join('')),
      moduleBytes: modules.reduce(
        (n, { _id, _creationTime, ...record }) => n + Buffer.byteLength(JSON.stringify(record)),
        0,
      ),
    }
  })
  assert.equal(moduleBytes, 0)
  assert.deepEqual(contentUsage, {
    used: documentBytes + moduleBytes,
    limit: includedStorage,
    reserved: 0,
    documentBytes,
    documentLimit: 3_500_000,
  })
  assert.equal(state.reviews[0].id, review.id)
  assert.equal(state.work[0].id, task.id)
  const invitation = async () => (await (await req('invites', { brandId, role: 'viewer' }, auth)).json()).code
  const join = { purpose: 'join', name: 'Reader', email: 'viewer@example.test', invite: await invitation() }
  await req('hosted/code', join)
  const member = cookie(await req('join', { ...join, code: f.codes.get(join.email) }))
  const viewer = await (await req('brands/' + brandId, undefined, member)).json()
  assert.equal(viewer.brand.modules, undefined)
  assert.equal(viewer.contentUsage, undefined)
  await tool('request_review', draft, member, 403)
  await req('invites', { brandId, role: 'editor' }, member, 403)
  await req('hosted/check-invite', join, '', 403)
  for (const provider of ['google', 'x']) {
    const start = async (body: object = {}, session = '', reply = 'code=local') => {
      const res = await req('auth/' + provider + '/start', body, session)
      const client = res.headers.getSetCookie()[0].split(';')[0]
      const url = new URL((await res.json()).url)
      assert.ok(!url.href.includes(brandId))
      const path = 'auth/' + provider + '/callback?' + reply + '&state=' + url.searchParams.get('state')
      return async () => req(path, undefined, client, 302)
    }
    const link = provider === 'google'
    const account = { link: true, returnBrandId: brandId }
    const cancelled = await start(account, auth, 'error=access_denied')
    assert.equal(
      (await cancelled()).headers.get('location'),
      '/?authError=cancelled#/' + brandId + '/settings',
    )
    assert.equal((await cancelled()).headers.get('location'), '/?authError=expired')
    const attempt = await start(link ? account : { invite: await invitation() }, link ? auth : '')
    assert.equal(
      (await attempt()).headers.get('location'),
      link ? '/?linked=google#/' + brandId + '/settings' : '/#/' + brandId + '/home',
    )
    assert.equal((await attempt()).headers.get('location'), '/?authError=expired')
    const signed = cookie(await (await start())())
    assert.equal(
      (await (await req('me', undefined, signed)).json()).brands[0].role,
      link ? 'owner' : 'viewer',
    )
    const module = link ? 'social' : 'search'
    for (const body of [
      { returnBrandId: brandId, returnModule: '//other.example' },
      { returnBrandId: 'https://other.example', returnModule: module },
      { returnBrandId: brandId, returnModule: module, invite: 'ignored' },
    ])
      await req('auth/' + provider + '/start', body, '', 400)
  }
  await req('logout', {}, auth)
  await req('me', undefined, auth, 401)
  await f.t.run(async (ctx) => {
    for (const row of await ctx.db.query('tickets').collect())
      if (row.key.startsWith('wait:')) await ctx.db.delete(row._id)
  })
  await req('auth/email/start', { email })
  const login = { email, code: f.codes.get(email) }
  const signed = cookie(await req('auth/email/verify', login))
  await req('auth/email/verify', login, '', 401)
  await req('brands/' + brandId, undefined, signed)
})
