import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { unzipSync } from 'fflate'

function localOrigin() {
  assert.ok(process.env.BASE_URL, 'Set BASE_URL to a fresh disposable local server')
  const url = new URL(process.env.BASE_URL)
  assert.ok(
    ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash,
    'BASE_URL must be a loopback HTTP(S) origin',
  )
  return url.origin
}

function client(origin, auth = {}) {
  async function request(path, { body, method = body === undefined ? 'GET' : 'POST', expect } = {}) {
    const headers = { ...auth }
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(body)
    }
    const response = await fetch(origin + path, {
      method,
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.ok(response.headers.get('x-request-id'))
    // Never print headers or response bodies. Setup and enrollment return credentials.
    assert.ok(
      expect ? response.status === expect : response.ok,
      `${method} ${path} expected ${expect ?? '2xx'}, got ${response.status}`,
    )
    if (expect) {
      await response.body?.cancel()
      return
    }
    return response
  }

  async function tool(name, args, expect) {
    const response = await request('/api/tools/' + name, { body: args, expect })
    return response?.json()
  }

  function brand(brandId) {
    return (name, args = {}, expect) => tool(name, { ...args, brandId }, expect)
  }
  return { request, tool, brand }
}

function upload(name, type, bytes) {
  const form = new FormData()
  form.set('file', new Blob([bytes], { type }), name)
  return form
}

const revision = ({ id, version }) => ({ id, version })
const claim = (work) => ({ ...revision(work), generation: work.generation })

async function enroll(origin) {
  const setupToken = process.env.SETUP_TOKEN
  assert.ok(setupToken, 'Set SETUP_TOKEN to the disposable server’s setup secret')
  const guest = client(origin)
  const setup = {
    setupToken,
    name: 'Test Owner',
    email: 'owner@example.test',
    password: 'Test-' + randomUUID(),
    brand: 'Juniper Press',
  }
  const status = await (await guest.request('/api/status')).json()
  assert.equal(status.setup, true, 'Use a new installation with an empty database')
  await guest.request('/api/setup', { body: { ...setup, setupToken: randomUUID() }, expect: 403 })
  const enrolled = await guest.request('/api/setup', { body: setup })
  const cookie = enrolled.headers.getSetCookie()[0]?.split(';')[0]
  assert.ok(cookie, 'Setup must issue a session cookie')
  await enrolled.body?.cancel()
  await guest.request('/api/setup', { body: { ...setup, email: 'another@example.test' }, expect: 409 })
  const owner = client(origin, { cookie })
  const me = await (await owner.request('/api/me')).json()
  assert.equal(me.actor.kind, 'person')
  assert.deepEqual(
    me.brands.map((b) => b.name),
    [setup.brand],
  )
  assert.equal(me.brands[0].role, 'owner')
  const { id: brandId } = me.brands[0]
  const other = await owner.tool('create_brand', { name: 'Cedar Books' })
  assert.ok(brandId && other.id && other.id !== brandId)
  await guest.brand(brandId)('list_work', {}, 401)
  return { owner, ownerId: me.actor.id, brandId, other, secrets: [setup.password, cookie.split('=')[1]] }
}

async function connect(origin, owner, name, brandIds) {
  const response = await owner.request('/api/agents', { body: { name, brandIds } })
  const { id, token } = await response.json()
  assert.ok(id && typeof token === 'string' && token.length > 0, 'Missing agent credential')
  const agent = client(origin, { authorization: 'Bearer ' + token })
  assert.deepEqual(await agent.tool('whoami', {}), { id, name, kind: 'agent' })
  const brands = await agent.tool('list_brands', {})
  assert.deepEqual(brands.map((b) => b.id).sort(), [...brandIds].sort())
  return { id, token, agent, run: agent.brand(brandIds[0]) }
}

test('a second agent continues reviewed work and the owner restores a portable brand', async (t) => {
  const origin = localOrigin()
  const { owner, ownerId, brandId, other, secrets } = await enroll(origin)
  const manage = owner.brand(brandId)
  t.diagnostic('Enrolled one owner and created two brands')

  const first = await connect(origin, owner, 'Researcher', [brandId])
  const second = await connect(origin, owner, 'Writer', [brandId, other.id])
  assert.notEqual(first.id, second.id)
  assert.ok(first.token !== second.token, 'Agents must have independent credentials')
  const privateTask = await owner.brand(other.id)('create_work', { title: 'Cedar catalog' })
  await first.agent.brand(other.id)('list_work', {}, 403)
  await first.agent.brand(other.id)('create_work', { title: 'Forbidden task' }, 403)
  await first.agent.request('/api/agents', {
    body: { name: 'Unapproved connection', brandIds: [brandId] },
    expect: 403,
  })
  const otherWork = await second.agent.brand(other.id)('list_work')
  assert.deepEqual(
    otherWork.map((w) => w.id),
    [privateTask.id],
  )
  await first.run('get_handoff', { id: privateTask.id }, 404)
  await first.run('set_review_policy', { version: 0, default: 'activity' }, 403)
  t.diagnostic('Checked agent permissions and brand isolation')

  const task = { title: 'Confirm the spring subscription price', requestId: randomUUID() }
  const work = await manage('create_work', task)
  assert.deepEqual(await manage('create_work', task), work)
  await manage('create_work', { ...task, title: 'Reused request' }, 409)
  const active = await first.run('claim_work', revision(work))
  assert.equal(active.claimantId, first.id)
  await second.run('claim_work', revision(active), 409)
  const checkpoint = 'Checked the spring rate card. Awaiting editorial review.'
  const saved = await first.run('update_work', {
    ...claim(active),
    action: 'checkpoint',
    checkpoint,
    next: 'Confirm the billing interval',
  })
  const draft = { section: 'profile', title: 'Spring subscription price', body: 'Juniper costs $59.' }
  const review = await first.run('save_record', draft)
  assert.equal(review.status, 'waiting')
  assert.equal(review.submittedBy.id, first.id)
  const pending = await second.run('get_brief', { task: draft.title })
  assert.deepEqual(pending.facts, [])
  assert.deepEqual(
    pending.pendingChanges.map((item) => item.id),
    [review.id],
  )
  await first.run('decide_review', { ...revision(review), decision: 'approved' }, 403)
  const comment = 'State that the rate is monthly.'
  await manage('decide_review', { ...revision(review), decision: 'changes_requested', comment })

  await second.run('manage_work', { ...revision(saved), action: 'takeover' }, 403)
  const taken = await manage('manage_work', { ...revision(saved), action: 'takeover' })
  assert.equal(taken.claimantId, ownerId)
  const assigned = await manage('manage_work', {
    ...revision(taken),
    action: 'reassign',
    assigneeId: second.id,
  })
  const queue = await second.run('list_work')
  assert.deepEqual(
    queue.map((item) => item.id),
    [assigned.id],
  )
  const handoff = await second.run('get_handoff', { id: queue[0].id })
  assert.equal(handoff.work.checkpoint, checkpoint)
  assert.equal(handoff.work.assigneeId, second.id)
  const resumed = await second.run('claim_work', revision(handoff.work))
  assert.equal(resumed.claimantId, second.id)
  assert.ok(resumed.generation > saved.generation)
  const late = { action: 'checkpoint', checkpoint: 'Obsolete draft' }
  await first.run('update_work', { ...claim(saved), ...late }, 409)
  // Isolate claimant, revision and generation checks with the other two fields current.
  await first.run('update_work', { ...claim(resumed), ...late }, 409)
  await second.run('update_work', { ...claim(resumed), version: saved.version, ...late }, 409)
  await second.run('update_work', { ...claim(resumed), generation: saved.generation, ...late }, 409)
  const current = await manage('get_handoff', { id: work.id })
  assert.equal(current.work.checkpoint, checkpoint)
  assert.equal(current.work.version, resumed.version)
  t.diagnostic('Recovered the checkpoint and rejected late writes')

  const requests = await second.run('list_reviews', { status: 'changes_requested' })
  assert.deepEqual(
    requests.map((item) => item.id),
    [review.id],
  )
  const feedback = await second.run('get_review', { id: requests[0].id })
  assert.equal(feedback.status, 'changes_requested')
  assert.equal(feedback.decisions[0].comment, comment)
  const record = { ...draft, body: 'Juniper costs $59 per month.' }
  const revised = await second.run('request_review', {
    ...revision(feedback),
    title: draft.title,
    body: record.body,
    record,
  })
  assert.equal(revised.status, 'waiting')
  assert.equal(revised.id, review.id)
  assert.equal(revised.submittedBy.id, second.id)
  assert.equal(revised.revisions[0].record.body, draft.body)
  await manage('decide_review', { ...revision(review), decision: 'approved' }, 409)
  assert.equal((await manage('search', { query: draft.title })).total, 0)
  const approved = await manage('decide_review', { ...revision(revised), decision: 'approved' })
  assert.equal(approved.status, 'approved')
  assert.ok(approved.resultId)
  await manage('decide_review', { ...revision(revised), decision: 'approved' }, 409)
  const brief = await second.run('get_brief', { task: draft.title })
  assert.deepEqual(
    brief.facts.map((f) => [f.id, f.text]),
    [[approved.resultId, record.body]],
  )
  assert.deepEqual(brief.pendingChanges, [])
  const hits = await second.run('search', { query: draft.title })
  assert.deepEqual(
    hits.results.map((result) => result.id),
    [approved.resultId],
  )
  const history = await manage('get_history', { id: approved.resultId })
  assert.deepEqual(
    history.revisions.map((r) => r.body),
    [record.body],
  )
  assert.equal(history.revisions[0].author.id, ownerId)
  assert.equal(history.revisions[0].proposedBy.id, second.id)
  assert.equal(history.revisions[0].reviewId, review.id)
  const otherBrief = await second.agent.brand(other.id)('get_brief', { task: draft.title })
  assert.deepEqual(otherBrief.facts, [])
  await second.run('restore_record', { id: approved.resultId, baseVersion: 1, version: 1 }, 403)
  const updated = await second.run('update_work', {
    ...claim(resumed),
    action: 'checkpoint',
    checkpoint: 'Approved price recorded.',
    output: record.body,
  })
  t.diagnostic('Confirmed the revised fact appears only after human approval')

  const asset = 'Juniper rate card — spring edition.\n'
  const path = '/api/brands/' + brandId
  const uploaded = await owner.request(path + '/assets', { body: upload('rate.txt', 'text/plain', asset) })
  const { id: assetId } = await uploaded.json()
  assert.ok(assetId)
  const [metadata] = await second.run('list_assets')
  assert.equal(metadata.id, assetId)
  assert.equal(metadata.key, undefined)
  assert.equal(await (await second.agent.request(metadata.path)).text(), asset)
  await first.agent.request('/api/brands/' + other.id + '/assets/' + assetId, { expect: 403 })
  await owner.request(`/api/brands/${other.id}/assets/${assetId}`, { expect: 404 })
  await second.agent.request(path + '/export', { expect: 403 })
  const zip = new Uint8Array(await (await owner.request(path + '/export')).arrayBuffer())
  const files = unzipSync(zip)
  const read = (name) => new TextDecoder().decode(files[name])
  assert.equal(JSON.parse(read('manifest.json')).brandId, brandId)
  const [file] = JSON.parse(read('library/index.json'))
  assert.equal(file.id, assetId)
  assert.equal(file.name, 'rate.txt')
  assert.equal(read(file.path), asset)
  for (const bytes of Object.values(files)) {
    for (const secret of [first.token, second.token, ...secrets]) {
      assert.ok(!Buffer.from(bytes).includes(secret), 'An archive member contains a credential')
    }
  }
  const imported = await owner.request('/api/import', { body: upload('juniper.zip', 'application/zip', zip) })
  const restored = await imported.json()
  assert.ok(restored.id && ![brandId, other.id].includes(restored.id))
  assert.equal(restored.name, brief.brandName)
  const copy = owner.brand(restored.id)
  assert.deepEqual(await copy('list_agents'), [])
  await second.agent.brand(restored.id)('list_work', {}, 403)
  const copyBrief = await copy('get_brief', { task: draft.title })
  assert.equal(copyBrief.brandId, restored.id)
  assert.deepEqual(copyBrief.facts, brief.facts)
  assert.deepEqual(await copy('get_history', { id: approved.resultId }), history)
  const archived = await copy('get_review', { id: review.id })
  assert.equal(archived.status, 'archived')
  assert.equal(archived.originalStatus, 'approved')
  assert.deepEqual(archived.decisions, approved.decisions)
  assert.deepEqual(archived.revisions, approved.revisions)
  const { work: paused } = await copy('get_handoff', { id: work.id })
  assert.equal(paused.status, 'paused')
  assert.equal(paused.claimantId, null)
  assert.equal(paused.assigneeId, null)
  assert.equal(paused.checkpoint, updated.checkpoint)
  assert.equal(paused.output, record.body)
  const restoredAsset = await owner.request(`/api/brands/${restored.id}/assets/${file.id}`)
  assert.equal(await restoredAsset.text(), asset)
  t.diagnostic('Verified restored knowledge, review history, paused work, attachments and isolation')

  const extra = await manage('create_work', { title: 'Check next season', assigneeId: first.id })
  const abandoned = await first.run('claim_work', revision(extra))
  const revoked = await owner.request('/api/agents/' + first.id, { method: 'DELETE' })
  await revoked.body?.cancel()
  await first.run('list_work', {}, 401)
  await first.run('update_work', { ...claim(abandoned), action: 'renew' }, 401)
  const released = await second.run('get_handoff', { id: extra.id })
  assert.equal(released.work.status, 'open')
  assert.equal(released.work.assigneeId, null)
  assert.equal(released.work.claimantId, null)
  assert.ok(released.work.generation > abandoned.generation)
  const done = await second.run('update_work', { ...claim(updated), action: 'complete' })
  assert.equal(done.status, 'completed')
  assert.equal((await copy('get_handoff', { id: work.id })).work.status, 'paused')
  t.diagnostic('Revoked one credential while the other completed the original task')
})
