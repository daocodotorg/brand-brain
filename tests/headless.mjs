import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { run } from '../scripts/brain.mjs'

test('headless enrollment, proxy origins, concurrent sign-in and scoped CLI access', async (t) => {
  const url = new URL(process.env.BASE_URL)
  assert.ok(
    url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      url.href === url.origin + '/' &&
      process.env.SETUP_TOKEN,
  )
  const origin = 'https://brain.example.test'
  const email = 'solo@example.test'
  const password = randomUUID()
  async function post(path, body, from = origin) {
    return fetch(url.origin + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: from },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    })
  }
  const status = await fetch(url.origin + '/api/status', { redirect: 'error' })
  assert.equal((await status.json()).setup, true)
  const initial = await fetch(url.origin + '/api/me?optional=1', { redirect: 'error' })
  assert.equal(initial.status, 200)
  assert.equal((await initial.json()).signIn.setup, true)
  assert.equal((await fetch(url.origin + '/api/me', { redirect: 'error' })).status, 401)
  const env = { BRAIN_URL: url.origin, BRAIN_SETUP_TOKEN: process.env.SETUP_TOKEN, BRAIN_PASSWORD: password }
  const token = await run(['bootstrap', 'Solo', email, 'Fieldwork', 'Research'], env)
  const call = async (name, args = {}) =>
    JSON.parse(await run([name, JSON.stringify(args)], { BRAIN_URL: url.origin, BRAIN_TOKEN: token }))
  const [{ id: brandId, role }] = await call('list_brands')
  assert.equal(role, 'editor')
  const work = await call('create_work', { brandId, title: 'Summarize sales calls', requestId: 'one' })
  assert.equal((await call('create_work', { requestId: 'one', title: work.title, brandId })).id, work.id)
  await assert.rejects(call('create_work', { brandId, title: 'Unrelated', requestId: 'one' }), /409/)
  assert.equal((await post('login', { email, password }, 'https://other.example.test')).status, 403)
  const valid = await post('login', { email, password })
  assert.equal(valid.status, 200)
  const cookie = valid.headers.get('set-cookie') ?? ''
  assert.ok(cookie.includes('HttpOnly') && cookie.includes('Secure') && cookie.includes('SameSite=Strict'))
  const tooLarge = await post('login', { email, password: 'x'.repeat(1024 * 1024) })
  assert.equal(tooLarge.status, 413)
  assert.ok((await tooLarge.json()).error)
  // Saturate the pool with independent local sign-ins. Hashing must release DB connections.
  const batch = Array.from({ length: 12 }, (_, i) =>
    post('login', { email: 'member-' + i + '@example.test', password }),
  )
  const replies = await Promise.all([...batch, post('login', { email, password })])
  assert.equal(replies.pop().status, 200)
  assert.ok(replies.every((r) => r.status === 401))
  t.diagnostic('The CLI created an owner, brand, scoped credential and task without a browser')
})
