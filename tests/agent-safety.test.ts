import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hostedTools } from '../src/cloud/agentTools'
import { agentTools } from '../src/server/catalog'
import { agentAction } from '../src/domain/agentSafety'
import { call, bearer, setup, origin } from './cloudMcpFixture'

async function writer(t: Parameters<typeof setup>[0], full = false) {
  const fixture = await setup(t)
  const { issue, brandId, request, cookie } = fixture
  const { id, token } = await issue({ independent: full, handoffBlocked: true })
  const path = '/api/agents/' + id + '/permissions'
  const { grant, version } = await request(path, { brandId }, { cookie })
  await request(path, { brandId, update: { version, grant: { ...grant, proposals: true } } }, { cookie })
  return { ...fixture, token, id }
}

test('all resolved agent tools have an explicit policy', () => {
  for (const catalog of [agentTools, hostedTools])
    for (const [name, tool] of Object.entries(catalog)) {
      const group = agentAction(name, {})
      assert.equal(['book', 'read', 'handoff'].includes(group), !tool.write, name)
    }
  assert.throws(() => agentAction('unclassified', {}), { status: 403 })
  assert.equal(agentAction('get_publish_handoff', {}), 'handoff')
  assert.equal(agentAction('update_brief', { action: 'request_review' }), 'review')
})

test('pause fences claims, rejects cached calls and stale controls, and keeps other connections usable', async (t) => {
  const { cookie, brandId, issue, request, tool, state, client, role } = await setup(t)
  const { id, token } = await issue({ independent: true })
  const sibling = await issue()
  const sdk = await client(token)
  const start = { brandId, title: 'New brief', requestId: 'a' }
  const claim = await call(sdk, 'start_brief', start)
  const url = '/api/agents/' + id + '/safety'
  const pause = { action: 'pause', brandId, version: 0 }
  await request(url, pause, bearer(token), 403)
  await role('editor')
  await request(url, pause, { cookie }, 403)
  await role('owner')
  await request(url, pause, { cookie })
  await tool(token, 'get_brief', { brandId, task: 'Draft' }, 401)
  await tool(token, 'start_brief', start, 401)
  await assert.rejects(sdk.listTools(), { code: 401 })
  await tool(sibling.token, 'get_context', { brandId })
  await request(url, { ...pause, action: 'resume' }, { cookie }, 409)
  await request(url, { ...pause, action: 'resume', version: 1 }, { cookie })
  const current = await state()
  assert.equal(current.agents.find((a) => a.id === id)?.handoffBlocked, true)
  const work = current.work.find((w) => w.id === claim.id)!
  assert.equal(work.status, 'paused')
  assert.equal(work.generation, claim.generation + 1)
  await tool(token, 'get_context', { brandId })
  await tool(
    token,
    'update_brief',
    {
      brandId,
      id: claim.id,
      generation: claim.generation,
      version: claim.version,
      action: 'complete',
      output: 'Late',
      requestId: 'late',
    },
    409,
  )
})

test('publishing has its own owner control even while YOLO is enabled', async (t) => {
  const { cookie, brandId, request, tool, human, id, token } = await writer(t, true)
  await human('set_agent_autonomy', { version: 0, enabled: true })
  const result = await tool(token, 'submit_draft', {
    brandId,
    title: 'Updates',
    body: 'Open',
    requestId: 'x',
  })
  const ref = { brandId, id: result.workId, version: result.workVersion }
  const url = '/api/agents/' + id + '/safety'
  await tool(token, 'get_publish_handoff', ref, 403)
  await request(url, { brandId, action: 'allowHandoff', version: 0 }, { cookie })
  const checks = await Promise.all([
    tool(token, 'get_publish_handoff', ref),
    tool(token, 'get_publish_handoff', ref),
  ])
  assert.equal(checks.filter((row) => row.ready).length, 1)
  assert.equal(checks.find((row) => !row.ready).status, 'unconfirmed')
  await request(url, { brandId, action: 'blockHandoff', version: 1 }, { cookie })
  await tool(token, 'get_publish_handoff', ref, 403)
})

test('MCP and HTTP share review budgets, identical pending drafts and transactional receipts', async (t) => {
  const { f, brandId, tool, state, client, token } = await writer(t)
  const sdk = await client(token)
  const draft = { brandId, title: 'Review', body: 'Text', requestId: '0' }
  const initial = await call(sdk, 'submit_draft', draft)
  assert.equal(initial.status, 'waiting')
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) => tool(token, 'submit_draft', { ...draft, requestId: 'copy' + i })),
  )
  for (const item of results) assert.deepEqual(item, initial)
  assert.equal((await state()).reviews.length, 1)
  await tool(token, 'submit_draft', { ...draft, requestId: 'copy2', title: 'changed' }, 409)
  const submit = (i: number) => ({ ...draft, body: 'Version ' + i, requestId: String(i) })
  for (let i = 1; i < 12; i++) await tool(token, 'submit_draft', submit(i))
  await call(sdk, 'submit_draft', submit(12), true)
  const denied = await f.app.request(origin + '/api/tools/submit_draft', {
    method: 'POST',
    headers: { ...bearer(token), 'content-type': 'application/json' },
    body: JSON.stringify(submit(12)),
  })
  assert.equal(denied.status, 429)
  assert.ok(Number(denied.headers.get('Retry-After')) > 0)
  assert.deepEqual(await tool(token, 'submit_draft', draft), initial)
  assert.equal((await state()).reviews.length, 12)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 61000)
  await tool(token, 'submit_draft', submit(12))
  assert.equal((await state()).reviews.length, 13)
})

test('a full review queue blocks additional submissions across windows, without blocking reads', async (t) => {
  const { brandId, tool, state, token } = await writer(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (let i = 0; i < 26; i++) {
    if (i % 10 === 0) now += 61000
    await tool(
      token,
      'submit_draft',
      { brandId, title: 'Queue', body: 'Draft ' + i, requestId: String(i) },
      i === 25 ? 409 : 200,
    )
  }
  assert.equal((await state()).reviews.length, 25)
  await tool(token, 'get_context', { brandId })
})

test('an operator hold survives replacing a token and preserves human access', async (t) => {
  const { brandId, issue, tool, state } = await setup(t)
  const a = await issue()
  const b = await issue()
  const before = process.env.BRAIN_PAUSED_AGENT_BRANDS
  t.after(() => {
    if (before === undefined) delete process.env.BRAIN_PAUSED_AGENT_BRANDS
    else process.env.BRAIN_PAUSED_AGENT_BRANDS = before
  })
  process.env.BRAIN_PAUSED_AGENT_BRANDS = 'other, ' + brandId
  for (const { token } of [a, b]) await tool(token, 'get_context', { brandId }, 403)
  await issue({}, 403)
  assert.equal((await state()).id, brandId)
})

test('completing a brief also uses review capacity when personal rules require a review', async (t) => {
  const { brandId, human, tool, state, token } = await writer(t, true)
  await human('set_personal_review', { mode: 'require', version: 0, reason: 'Check the draft' })
  const { id, generation, version } = await tool(token, 'start_brief', {
    brandId,
    title: 'First',
    requestId: 'start',
  })
  const result = await tool(token, 'update_brief', {
    brandId,
    id,
    version,
    generation,
    action: 'complete',
    output: 'Done',
    requestId: 'finish',
  })
  assert.ok(result.reviewId)
  for (let i = 0; i < 12; i++)
    await tool(
      token,
      'submit_draft',
      { brandId, title: 'Other', body: 'Text ' + i, requestId: 'draft' + i },
      i === 11 ? 429 : 200,
    )
  assert.equal((await state()).reviews.length, 12)
})

test('rotating a token never restores paused access or a spent review budget', async (t) => {
  const { brandId, cookie, token, id, request, tool } = await writer(t)
  const draft = (i: number) => ({ brandId, title: 'New', body: 'Text ' + i, requestId: String(i) })
  for (let i = 0; i < 12; i++) await tool(token, 'submit_draft', draft(i))
  const path = '/api/agents/' + id
  await request(path + '/safety', { brandId, version: 0, action: 'pause' }, { cookie })
  const fresh = await request(path + '/rotate', { brandId }, { cookie })
  await tool(fresh.token, 'get_context', { brandId }, 401)
  await request(path + '/safety', { brandId, version: 1, action: 'resume' }, { cookie })
  await tool(token, 'get_context', { brandId }, 401)
  await tool(fresh.token, 'submit_draft', draft(12), 429)
})
