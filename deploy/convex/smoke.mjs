import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function smoke({ origin, compose, invite, code, storage }) {
  const email = 'owner@example.test'
  const token = invite(email)
  let cookie
  async function request(path, data, status = 200, auth) {
    const form = data instanceof FormData
    const res = await fetch(origin + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        origin,
        ...(cookie && { cookie }),
        ...(auth && { authorization: auth }),
        ...(data && !form && { 'content-type': 'application/json' }),
      },
      body: data ? (form ? data : JSON.stringify(data)) : undefined,
    })
    assert.equal(res.status, status, path + ' returned ' + res.status)
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    return res.json()
  }
  const shell = await fetch(origin)
  assert.equal(shell.status, 200)
  assert.equal(shell.headers.get('cache-control'), 'no-cache')
  assert.equal((await fetch(origin + '/assets/retired.js')).status, 404)
  const status = await request('status')
  assert.equal(status.deployment.edition, 'self-hosted')
  assert.equal(status.email, true)
  assert.equal(status.localInbox, true)
  assert.equal(compose(['exec', '-T', 'web', 'test', '-f', 'src/cloud/api.ts']), '')
  assert.deepEqual(status.providers, [])
  assert.equal(
    (await fetch(origin + '/api/status', { headers: { origin: 'https://attacker.invalid' } })).status,
    403,
  )
  const details = { email, purpose: 'owner', invite: token }
  await request('hosted/check-invite', details)
  await request('hosted/code', { ...details, email: 'other@example.test' }, 403)
  await request('hosted/code', details)
  const { proof } = await request('hosted/verify', { ...details, code: code(email) })
  const form = new FormData()
  for (const [key, value] of Object.entries({ email, proof, name: 'Tester', brand: 'Local test' }))
    form.set(key, value)
  const { brand } = await request('hosted/enroll', form, 201, 'Invite ' + token)
  await request('hosted/check-invite', details, 403)
  assert.equal((await request('me')).brands[0].role, 'owner')
  await request('hosted/brands/' + brand.id + '/storage-requests', { totalGiB: 40 }, 404)
  storage(brand.id, 40)
  await request('tools/save_record', {
    brandId: brand.id,
    requestId: randomUUID(),
    section: 'goals',
    title: 'Example',
    body: 'Stored locally.',
  })
  compose(['restart', 'backend'])
  compose(['up', '--wait', '-d', '--no-build', 'web'])
  const saved = await request('brands/' + brand.id)
  assert.equal(saved.brand.entries.length, 1)
  assert.equal(saved.contentUsage.limit, 40 * 1024 ** 3)
  await checkAgent(origin, brand.id, cookie, request)
  await request('logout', {})
  await request('me', undefined, 401)
  if (process.env.BROWSER_CHANNEL) await checkSetupForm(origin, invite, code)
  console.log('Passed local Convex enrollment, invitation, session, origin, persistence and logout checks.')
}

async function checkSetupForm(origin, invite, code) {
  const { chromium, expect } = await import('@playwright/test')
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(12000)
    const email = 'mobile@example.test'
    const ownerName = 'Lena'
    const field = (name) => page.getByLabel(name, { exact: true })
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    await page.goto(origin + '/#start')
    await field('Setup code').fill(invite(email))
    await click('Continue')
    await field('Email').fill(email)
    await field('Your name').fill(ownerName)
    await click('Get a local code')
    await field('Email code').waitFor()
    await field('Email code').fill(code(email))
    await click('Continue')
    await field('Brand name').fill('Local mobile')
    await click('Create workspace')
    await page.waitForURL(/\/home$/)
    const me = await page.request.get(origin + '/api/me')
    assert.equal(me.status(), 200)
    const { actor, brands } = await me.json()
    const id = brands[0].id
    console.log('Passed mobile setup and authenticated browser session.')
    await page.setViewportSize({ width: 1360, height: 920 })
    await page.reload()
    const rail = page.getByRole('navigation', { name: 'Brand workspace' })
    await expect(rail.getByRole('button', { name: 'Book', exact: true })).toBeVisible()
    const response = await page.request.post(origin + '/api/tools/list_modules', { data: { brandId: id } })
    assert.equal(response.status(), 200)
    assert.deepEqual(await response.json(), [])
    console.log('Passed local Convex Brain navigation without installed modules.')
  } finally {
    await browser.close()
  }
}

async function checkAgent(origin, brandId, cookie, request) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const url = new URL('/mcp', origin)
  assert.equal((await fetch(url, { method: 'POST' })).status, 401)
  const { id, token } = await request('agents', { name: 'Local reader', brandIds: [brandId] })
  const authorization = 'Bearer ' + token
  const client = new Client({ name: 'local-check', version: '1' })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization, 'X-Daoco-Tool-Search': 'off' } },
      }),
    )
    const { tools } = await client.listTools()
    assert.ok(tools.some((tool) => tool.name === 'get_context'))
    assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint))
    const result = await client.callTool({ name: 'get_context', arguments: { brandId } })
    assert.ok(!result.isError)
    assert.match(JSON.stringify(result.content), /Stored locally/)
  } finally {
    await client.close()
  }
  const revoked = await fetch(origin + '/api/agents/' + id, { method: 'DELETE', headers: { cookie, origin } })
  assert.equal(revoked.status, 200)
  await request('tools/get_context', { brandId }, 401, authorization)
  console.log('Passed read-only MCP, saved Book context and revocation checks.')
}
