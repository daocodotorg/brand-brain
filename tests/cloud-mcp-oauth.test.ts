import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { auth, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { fixture } from './cloudFixture'
import { establish, gateway, token } from '../src/cloud/auth'
import type { Args } from '../src/domain/types'

const origin = 'https://candidate.example.test'
const endpoint = origin + '/mcp'
const redirect = 'http://127.0.0.1:53092/callback'
const email = 'mira@example.test'

function setup(t: TestContext) {
  const f = fixture(origin)
  t.after(f.restore)
  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) =>
    f.app.request(new Request(input, init))
  const post = async (path: string, body: Args, cookie = '', expected = 200) => {
    const response = await f.app.request(origin + '/api/' + path, {
      method: 'POST',
      headers: { origin, cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(
      response.status,
      expected,
      path + ' ' + (response.status === expected ? '' : await response.clone().text()),
    )
    return response
  }
  const form = async (
    path: string,
    values: Record<string, string>,
    expected = 200,
    headers: Record<string, string> = {},
  ) => {
    const response = await f.app.request(origin + '/api/mcp/' + path, {
      method: 'POST',
      body: new URLSearchParams(values),
      headers,
    })
    assert.equal(
      response.status,
      expected,
      path + ' ' + (response.status === expected ? '' : await response.clone().text()),
    )
    return response
  }
  async function begin(url: string) {
    const response = await f.app.request(url, { headers: { 'sec-fetch-site': 'cross-site' } })
    assert.equal(response.status, 302)
    const id = new URL(response.headers.get('location')!, origin).searchParams.get('connect')!
    const cookie = response.headers.getSetCookie()[0].split(';')[0]
    return { id, cookie }
  }
  async function login(flow: { id: string; cookie: string }) {
    const body = { email, connect: flow.id }
    await post('auth/email/start', body, flow.cookie)
    const res = await post('auth/email/verify', { ...body, code: f.codes.get(email) }, flow.cookie)
    const cookie = flow.cookie + '; ' + res.headers.getSetCookie()[0].split(';')[0]
    const me = await (await f.app.request(origin + '/api/me', { headers: { cookie } })).json()
    return { cookie, actorId: me.actor.id, brands: me.brands }
  }
  const register = async (method = 'none') =>
    (
      await post(
        'mcp/register',
        {
          client_name: 'Local writer',
          redirect_uris: [redirect],
          grant_types: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_method: method,
        },
        '',
        201,
      )
    ).json()
  function authorize(client_id: string, verifier = token()) {
    const p = new URLSearchParams({
      client_id,
      redirect_uri: redirect,
      code_challenge_method: 'S256',
      response_type: 'code',
      resource: endpoint,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      state: 'roundtrip',
    })
    return { url: origin + '/api/mcp/authorize?' + p, verifier }
  }
  async function machine(access: string, resource = endpoint) {
    const client = new Client({ name: 'Test agent', version: '1' })
    t.after(() => client.close())
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        fetch: fetchFn,
        requestInit: { headers: { Authorization: 'Bearer ' + access } },
      }),
    )
    return client
  }
  return { f, fetchFn, post, form, begin, login, register, authorize, machine }
}

const base = {
  agent: 'My writer',
  brand: 'Pine Studio',
  briefs: false,
  proposals: true,
  outcomes: false,
  installations: {},
}

test('invitation-only MCP keeps sign-in and consent but cannot provision people or brands', async (t) => {
  const { f, begin, post, register, authorize, login } = setup(t)
  const prior = process.env.BRAIN_INVITE_ONLY
  t.after(() => {
    if (prior === undefined) delete process.env.BRAIN_INVITE_ONLY
    else process.env.BRAIN_INVITE_ONLY = prior
  })
  const { client_id } = await register()
  const { url } = authorize(client_id)
  const flow = await begin(url)
  const started = { email: 'pending@example.test', connect: flow.id }
  await post('auth/email/start', started, flow.cookie)
  assert.ok(f.codes.get(started.email))

  process.env.BRAIN_INVITE_ONLY = '1'
  const info = await f.app.request(origin + '/api/mcp/connection?id=' + flow.id, {
    headers: { cookie: flow.cookie },
  })
  assert.equal((await info.json()).inviteOnly, true)
  await post('auth/email/verify', { ...started, code: f.codes.get(started.email) }, flow.cookie, 401)
  await post('auth/email/start', { email, connect: flow.id }, flow.cookie)
  assert.equal(f.codes.has(email), false)
  await post('auth/email/start', { email, connect: flow.id }, '', 400)
  // Earlier web servers and an in-flight provider callback still hit the Convex gate.
  const key = await f.t.run(async ({ db }) => {
    const row = (await db.query('tickets').collect()).find((r) => r.key.startsWith('mcp-flow:'))
    return row!.key.slice('mcp-flow:'.length)
  })
  for (const op of ['send', 'verify'])
    await assert.rejects(gateway(op, { purpose: 'signup', invite: key, email }), { status: 403 })
  await assert.rejects(gateway('identity', { mcpFlow: key, name: 'Mira', provider: 'x', subject: '1234' }), {
    status: 404,
  })
  assert.equal(await f.t.run(({ db }) => db.query('people').first()), null)

  const owner = await f.t.run(({ db }) => db.insert('people', { name: 'Mira', email }))
  const { actorId, cookie } = await login(flow)
  assert.equal(actorId, owner)
  const grant = { ...base, actorId }
  await post('mcp/decide', { id: flow.id, allow: true, grant }, cookie, 403)
  assert.equal(await f.t.run(({ db }) => db.query('brands').first()), null)
  const brandId = crypto.randomUUID()
  await f.t.run(async ({ db }) => {
    await db.insert('brands', { key: brandId, name: 'Pine Studio', createdAt: new Date().toISOString() })
    await db.insert('memberships', { person: owner, brand: brandId, role: 'owner' })
  })
  const decision = await post(
    'mcp/decide',
    { id: flow.id, allow: true, grant: { ...grant, brandId } },
    cookie,
  )
  assert.ok(new URL((await decision.json()).url).searchParams.has('code'))
})

test('SDK starts from just /mcp, creates the first brand, proposes sourced guidance and returns an edited draft', async (t) => {
  const { f, fetchFn, begin, post, login, form, machine } = setup(t)
  let info: OAuthClientInformationMixed | undefined,
    tokens: OAuthTokens | undefined,
    url: URL | undefined,
    verifier = ''
  const authProvider: OAuthClientProvider = {
    redirectUrl: redirect,
    clientMetadata: {
      client_name: 'Test agent',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    },
    state: () => 'test state',
    clientInformation: () => info,
    saveClientInformation: (value) => {
      info = value
    },
    tokens: () => tokens,
    saveTokens: (value) => {
      tokens = value
    },
    saveCodeVerifier: (value) => {
      verifier = value
    },
    codeVerifier: () => verifier,
    redirectToAuthorization: (value) => {
      url = value
    },
  }
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), { authProvider, fetch: fetchFn })
  const initial = new Client({ name: 'Fresh client', version: '1' })
  await assert.rejects(initial.connect(transport), UnauthorizedError)
  assert.ok(url && info)
  const flow = await begin(url.href)
  const { actorId, cookie, brands } = await login(flow)
  assert.deepEqual(brands, [])
  const grant = { ...base, actorId }
  const decision = { id: flow.id, allow: true, grant }
  const callback = new URL((await (await post('mcp/decide', decision, cookie)).json()).url)
  assert.equal(callback.searchParams.get('state'), 'test state')
  assert.equal(callback.searchParams.get('iss'), origin)
  assert.equal(callback.origin + callback.pathname, redirect)
  await post('mcp/decide', decision, cookie, 400)
  assert.equal(await f.t.run(({ db }) => db.query('agents').first()), null)
  const code = callback.searchParams.get('code')!
  await transport.finishAuth(code)
  assert.ok(tokens?.refresh_token)
  const sdk = await machine(tokens.access_token)
  assert.match(sdk.getInstructions()!, /website or notes/)
  const listed = await sdk.listTools()
  assert.equal(listed.nextCursor, undefined)
  assert.doesNotMatch(sdk.getInstructions() ?? '', /search_tools|call_tool/)
  const tools = listed.tools.map((t) => t.name)
  for (const tool of listed.tools) {
    for (const key of ['readOnlyHint', 'destructiveHint', 'openWorldHint'] as const)
      assert.equal(typeof tool.annotations?.[key], 'boolean', tool.name + '.' + key)
  }
  for (const name of ['whoami', 'list_brands', 'get_brief', 'submit_draft', 'propose_record']) {
    assert.deepEqual(listed.tools.find((tool) => tool.name === name)?.annotations, {
      readOnlyHint: !['submit_draft', 'propose_record'].includes(name),
      destructiveHint: false,
      openWorldHint: false,
    })
  }
  for (const name of [
    'propose_record',
    'submit_draft',
    'get_proposal',
    'list_my_reviews',
    'get_review_handoff',
  ])
    assert.ok(tools.includes(name))
  const [{ id: brandId, name }] = ((await sdk.callTool({ name: 'list_brands' })).structuredContent as Args)
    .result as Args[]
  assert.equal(name, base.brand)
  for (const name of ['search_tools', 'call_tool']) {
    assert.ok(!tools.includes(name))
    const args = name === 'call_tool' ? { name: 'get_context', arguments: {} } : {}
    assert.ok((await sdk.callTool({ name, arguments: { brandId, ...args } })).isError)
  }
  const call = async (name: string, args: Args = {}, denied = false) => {
    const result = await sdk.callTool({ name, arguments: { brandId, ...args } })
    assert.equal(!!result.isError, denied, name + ' ' + JSON.stringify(result.content).slice(0, 270))
    return result.structuredContent as Args
  }
  const human = async (name: string, args: Args) =>
    (await post('tools/' + name, { brandId, requestId: token(), ...args }, cookie)).json()
  const task = 'Write a post for Friday’s roast'
  assert.ok((await call('get_brief', { task })).gaps.some((g: Args) => g.field === 'profile'))
  for (const name of ['create_brand', 'decide_review', 'save_record', 'list_briefs', 'record_result'])
    await call(name, {}, true)
  await call('get_brief', { task, brandId: 'other' }, true)
  await human('set_review_policy', { version: 0, default: 'activity', goals: 'blocked' })
  const fact = {
    section: 'profile',
    title: 'Roast',
    body: 'Peru, honey and apricot.',
    source: 'Owner notes',
    requestId: token(),
  }
  await call('propose_record', { ...fact, section: 'goals' }, true)
  await human('set_agent_autonomy', { version: 0, enabled: true })
  const entry = await call('propose_record', fact)
  await human('set_agent_autonomy', { version: 1, enabled: false })
  assert.equal(entry.status, 'waiting')
  const bookReview = await call('get_review_handoff', { id: entry.reviewId })
  assert.equal(bookReview.reviewUrl, entry.reviewUrl)
  assert.equal(bookReview.record.source, fact.source)
  assert.deepEqual(
    (await call('list_my_reviews')).reviews.map((r: Args) => r.id),
    [entry.reviewId],
  )
  assert.deepEqual(await call('propose_record', fact), entry)
  assert.equal((await call('get_brief', { task })).facts.length, 0)
  await human('decide_review', { id: entry.reviewId, version: entry.version, decision: 'approved' })
  assert.equal((await call('get_brief', { task })).facts[0].text, fact.body)
  assert.ok(tools.includes('propose_archive'))
  const doc = await human('save_record', { section: 'library', title: 'Old handbook', body: 'Old policy' })
  const current = await call('get_record', { id: doc.id })
  const archive = { id: doc.id, baseVersion: current.latestVersion, reason: 'Superseded', requestId: token() }
  const pending = await call('propose_archive', archive)
  assert.equal(pending.status, 'waiting')
  assert.equal(pending.reviewUrl, origin + '/#/' + brandId + '/reviews/' + pending.reviewId)
  assert.deepEqual(await call('propose_archive', archive), pending)
  assert.equal((await call('get_record', { id: doc.id })).body, 'Old policy')
  await human('decide_review', { id: pending.reviewId, version: pending.version, decision: 'approved' })
  await call('get_record', { id: doc.id }, true)
  assert.equal((await call('get_proposal', { reviewId: pending.reviewId })).recordVersion, 2)
  const draft = { title: 'Friday launch', body: 'First draft', requestId: token() }
  const proposal = await call('submit_draft', draft)
  assert.ok(proposal.workId)
  assert.equal(proposal.reviewUrl, origin + '/#/' + brandId + '/reviews/' + proposal.reviewId)
  assert.deepEqual(await call('submit_draft', draft), proposal)
  await call('submit_draft', { ...draft, body: 'changed' }, true)
  const id = proposal.reviewId
  await human('decide_review', {
    id,
    version: proposal.version,
    decision: 'changes_requested',
    comment: 'Mention honey',
  })
  const handoff = await call('get_review_handoff', { id })
  assert.match(handoff.nextAction, /submit_draft/)
  assert.equal(handoff.feedback, 'Mention honey')
  assert.equal(handoff.reviewUrl, proposal.reviewUrl)
  const feedback = await call('get_proposal', { reviewId: id })
  assert.equal(feedback.feedback, 'Mention honey')
  const revised = await call('submit_draft', {
    ...draft,
    reviewId: id,
    version: feedback.version,
    body: 'Notes of honey',
    requestId: token(),
  })
  assert.equal(revised.reviewId, id)
  const edited = await human('edit_review', {
    id,
    version: revised.version,
    body: 'Apricot and honey from Peru.',
  })
  assert.equal((await call('get_proposal', { reviewId: id })).body, undefined)
  await human('decide_review', { id, version: edited.version, decision: 'approved' })
  assert.equal((await call('get_proposal', { reviewId: id })).body, edited.body)
  assert.equal((await call('get_review_handoff', { id })).body, edited.body)
  assert.deepEqual(
    new Set((await call('list_my_reviews', { status: 'approved' })).reviews.map((r: Args) => r.id)),
    new Set([entry.reviewId, pending.reviewId, id]),
  )
  const previous = tokens
  assert.equal(await auth(authProvider, { serverUrl: endpoint, fetchFn }), 'AUTHORIZED')
  assert.notEqual(tokens.access_token, previous.access_token)
  assert.notEqual(tokens.refresh_token, previous.refresh_token)
  await assert.rejects(sdk.listTools(), { code: 401 })
  const renewed = await machine(tokens.access_token)
  assert.deepEqual(((await renewed.callTool({ name: 'whoami' })).structuredContent as Args).name, base.agent)
  await form(
    'token',
    {
      grant_type: 'refresh_token',
      resource: endpoint,
      client_id: info.client_id,
      refresh_token: previous.refresh_token!,
    },
    400,
  )
  await assert.rejects(renewed.listTools(), { code: 401 })
  assert.equal(await f.t.run(({ db }) => db.query('agents').first()), null)
})

test('Signup needs a valid browser request and preserves callback, account, cancellation and PKCE checks', async (t) => {
  const { f, begin, post, form, register, authorize } = setup(t)
  const { client_id } = await register()
  const { url } = authorize(client_id)
  for (const [field, value] of [
    ['redirect_uri', 'https://other.example/callback'],
    ['resource', origin],
    ['code_challenge_method', 'plain'],
    ['scope', 'admin'],
  ]) {
    const other = new URL(url)
    other.searchParams.set(field, value)
    const res = await f.app.request(other.href)
    assert.equal(res.status, 400)
    assert.equal(res.headers.get('location'), null)
  }
  for (const uri of ['http://example.test/cb', 'https://example.test/cb#fragment', 'javascript:alert(1)'])
    await post('mcp/register', { redirect_uris: [uri] }, '', 400)
  const { id, cookie } = await begin(url)
  const connectUrl = origin + '/api/mcp/connection?id=' + id
  assert.equal((await f.app.request(connectUrl)).status, 400)
  assert.deepEqual(await (await f.app.request(connectUrl, { headers: { cookie } })).json(), {
    name: 'Local writer',
    destination: new URL(redirect).host,
  })
  await post('auth/email/start', { email })
  await post('auth/email/start', { email, connect: id }, '', 400)
  await post('auth/email/start', { email, connect: token() }, cookie, 400)
  await post('hosted/code', { email, purpose: 'signup', connect: id }, cookie, 400)
  assert.equal(f.codes.has(email), false)
  const actorId = await f.t.run(({ db }) => db.insert('people', { name: 'Reader' }))
  const session = (await establish(actorId)).split(';')[0]
  const grant = { ...base, actorId }
  const allow = { id, allow: true, grant }
  await post('mcp/decide', allow, session, 400)
  const signed = cookie + '; ' + session
  await post('mcp/decide', { ...allow, grant: { ...grant, actorId: 'other' } }, signed, 403)
  await post('mcp/decide', { ...allow, grant: { ...grant, brandId: 'not-mine' } }, signed, 403)
  const denied = new URL((await (await post('mcp/decide', { id, allow: false }, cookie)).json()).url)
  assert.equal(denied.searchParams.get('error'), 'access_denied')
  assert.equal(denied.searchParams.get('code'), null)
  const retry = await begin(url)
  const callback = await (
    await post('mcp/decide', { ...allow, id: retry.id }, retry.cookie + '; ' + session)
  ).json()
  // Even if the exchange fails, the first brand already exists. A retry
  // must select that brand instead of creating a duplicate.
  const duplicate = await begin(url)
  await post('mcp/decide', { ...allow, id: duplicate.id }, duplicate.cookie + '; ' + session, 403)
  const code = new URL(callback.url).searchParams.get('code')!
  await form(
    'token',
    {
      client_id,
      grant_type: 'authorization_code',
      resource: endpoint,
      code,
      redirect_uri: redirect,
      code_verifier: token(),
    },
    400,
  )
  assert.equal(await f.t.run(({ db }) => db.query('agents').first()), null)
})

test('Read-only OAuth is limited to MCP and observers lose access on expiry, role change and revocation', async (t) => {
  const { f, begin, post, form, register, authorize, login, machine } = setup(t)
  const { client_id, client_secret } = await register('client_secret_basic')
  const headers = {
    Authorization: 'Basic ' + Buffer.from(client_id + ':' + client_secret).toString('base64'),
  }
  const { url, verifier } = authorize(client_id)
  const otherPort = redirect.replace('53092', '53093')
  const request = new URL(url)
  request.searchParams.set('redirect_uri', otherPort + '/other')
  assert.equal((await f.app.request(request.href)).status, 400)
  request.searchParams.set('redirect_uri', otherPort)
  const flow = await begin(request.href)
  const { cookie, actorId } = await login(flow)
  const { url: back } = await (
    await post(
      'mcp/decide',
      { id: flow.id, allow: true, grant: { ...base, actorId, proposals: false } },
      cookie,
    )
  ).json()
  const callback = new URL(back)
  assert.equal(callback.origin + callback.pathname, otherPort)
  const exchange = {
    code: callback.searchParams.get('code')!,
    grant_type: 'authorization_code',
    resource: endpoint,
    redirect_uri: otherPort,
    code_verifier: verifier,
  }
  await form('token', { ...exchange, client_id }, 400)
  await form('token', { ...exchange, resource: origin }, 400, headers)
  const { access_token, refresh_token, expires_in } = await (
    await form('token', exchange, 200, headers)
  ).json()
  assert.equal(expires_in, 900)
  const sdk = await machine(access_token)
  const tools = (await sdk.listTools()).tools
  assert.ok(tools.every((x) => x.annotations?.readOnlyHint))
  assert.ok(!tools.some((x) => x.name === 'propose_record'))
  const [{ id: brandId, role }] = ((await sdk.callTool({ name: 'list_brands' })).structuredContent as Args)
    .result as Args[]
  assert.equal(role, 'viewer')
  const denied = await sdk.callTool({
    name: 'call_tool',
    arguments: {
      brandId,
      name: 'submit_draft',
      arguments: { title: 'Out of scope', body: 'No', requestId: token() },
    },
  })
  assert.equal(denied.isError, true)
  const external = await f.app.request(origin + '/api/tools/whoami', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + access_token },
    body: '{}',
  })
  assert.equal(external.status, 401)
  const membership = await f.t.run(async ({ db }) => (await db.query('memberships').unique())!)
  const renew = { grant_type: 'refresh_token', resource: endpoint, refresh_token }
  await f.t.run(({ db }) => db.patch(membership._id, { role: 'editor' }))
  await assert.rejects(sdk.listTools(), { code: 401 })
  await form('token', renew, 400, headers)
  await f.t.run(async ({ db }) => {
    await db.patch(membership._id, { role: 'owner' })
    const row = (await db.query('agents').unique())!
    await db.patch(row._id, { oauth: { ...row.oauth!, accessExpires: Date.now() - 1 } })
  })
  await assert.rejects(sdk.listTools(), { code: 401 })
  const rotated = await (await form('token', renew, 200, headers)).json()
  const app = await machine(rotated.access_token)
  await form('revoke', { token: rotated.refresh_token }, 200, headers)
  await assert.rejects(app.listTools(), { code: 401 })
  await form('token', { ...renew, refresh_token: rotated.refresh_token }, 400, headers)
})

async function connections(t: TestContext) {
  const { f, begin, post, form, register, authorize, login, machine } = setup(t)
  const { client_id } = await register()
  const start = async () => {
    const { url, verifier } = authorize(client_id)
    return { ...(await begin(url)), verifier }
  }
  const first = await start()
  const { cookie, actorId } = await login(first)
  const session = cookie.split('; ')[1]
  async function consent(flow: typeof first, grant: Args) {
    const decision = await post(
      'mcp/decide',
      { allow: true, id: flow.id, grant: { ...base, actorId, ...grant } },
      flow.cookie + '; ' + session,
    )
    const code = new URL((await decision.json()).url).searchParams.get('code')!
    return {
      code,
      client_id,
      resource: endpoint,
      redirect_uri: redirect,
      grant_type: 'authorization_code',
      code_verifier: flow.verifier,
    }
  }
  const exchange = async (data: Record<string, string>) =>
    machine((await (await form('token', data)).json()).access_token)
  return { f, first, start, consent, exchange, cookie, session, post, form }
}

test('brand setup batches preserve rules, ownership, rollback and withdrawal history', async (t) => {
  const { first, start, consent, exchange, cookie, post } = await connections(t)
  const sdk = await exchange(await consent(first, { independent: true, briefs: true, outcomes: true }))
  const [{ id: brandId }] = ((await sdk.callTool({ name: 'list_brands' })).structuredContent as Args).result
  const limited = await exchange(await consent(await start(), { brand: undefined, brandId }))
  async function call(name: string, args: Args = {}, denied = false, client = sdk) {
    const reply = await client.callTool({ name, arguments: { brandId, ...args } })
    assert.equal(!!reply.isError, denied, name + ' ' + JSON.stringify(reply.content))
    return reply.structuredContent as Args
  }
  assert.match(sdk.getInstructions()!, /get_brand_setup/)
  assert.equal((await call('get_brand_setup')).identity.saved, false)
  await call('get_brand_setup', {}, true, limited)
  await call('extract_brand_identity', { url: 'https://example.org' }, true, limited)
  await call('extract_brand_identity', { url: 'file:///brand' }, true)
  await post(
    'tools/set_review_policy',
    { brandId, requestId: token(), version: 0, default: 'activity', profile: 'ask', goals: 'blocked' },
    cookie,
  )
  const entry = {
    section: 'profile',
    title: 'Former product',
    body: 'No longer offered.',
    source: 'Owner notes',
  }
  const voice = { ...entry, section: 'guidelines', title: 'Tone', body: 'Write clearly.' }
  await call(
    'propose_records',
    { requestId: token(), records: [voice, { ...entry, section: 'goals' }] },
    true,
  )
  assert.equal((await call('get_brief', { task: 'Tone' })).rules.length, 0)
  const batch = { requestId: token(), records: [entry, voice] }
  const saved = await call('propose_records', batch)
  assert.deepEqual(await call('propose_records', batch), saved)
  assert.deepEqual(
    saved.results.map((r: Args) => r.status),
    ['waiting', 'applied'],
  )
  const { reviewId, version, reviewUrl } = saved.results[0]
  assert.equal(reviewUrl, origin + '/#/' + brandId + '/reviews/' + reviewId)
  const withdraw = { reviewId, version, requestId: token() }
  await call('withdraw_proposal', withdraw, true, limited)
  await call('withdraw_proposal', { ...withdraw, version: version + 1 }, true)
  const result = await call('withdraw_proposal', withdraw)
  assert.equal(result.status, 'withdrawn')
  assert.deepEqual(await call('withdraw_proposal', withdraw), result)
  assert.equal((await call('get_proposal', { reviewId })).status, 'withdrawn')
  await call('withdraw_proposal', { ...withdraw, requestId: token() }, true)
  await call('propose_records', { requestId: token(), records: [{ ...entry, reviewId }] }, true)
})

test('Full Brain OAuth follows Book rules without YOLO and keeps notify receipts scoped to the proposer', async (t) => {
  const { f, first, start, consent, exchange, cookie, post } = await connections(t)
  const sdk = await exchange(await consent(first, { independent: true, briefs: true, outcomes: true }))
  const [{ id: brandId }] = ((await sdk.callTool({ name: 'list_brands' })).structuredContent as Args).result
  const limited = await exchange(await consent(await start(), { brand: undefined, brandId }))
  const human = async (name: string, args: Args, expected = 200) =>
    (await post('tools/' + name, { brandId, requestId: token(), ...args }, cookie, expected)).json()
  async function call(name: string, args: Args, denied = false, client = sdk) {
    const reply = await client.callTool({
      name,
      arguments: { brandId, ...args },
    })
    assert.equal(!!reply.isError, denied, name + ' ' + JSON.stringify(reply.content))
    return reply.structuredContent as Args
  }
  const propose = 'propose_record'
  const fact = { section: 'profile', title: 'Studio', body: 'Based in Portland.', source: 'Owner notes' }
  await human('set_review_policy', { version: 0, default: 'activity', profile: 'ask', goals: 'notify' })
  const held = await call(propose, { ...fact, requestId: token() })
  assert.equal(held.status, 'waiting')
  const goal = { ...fact, section: 'goals', title: 'Reach', body: 'Reach 50 stores.', requestId: token() }
  const saved = await call(propose, goal)
  assert.equal(saved.status, 'applied')
  assert.equal(saved.version, 1)
  assert.equal(saved.recordVersion, 1)
  assert.equal(saved.reviewUrl, origin + '/#/' + brandId + '/reviews/' + saved.reviewId)
  assert.equal((await call('get_record', { id: saved.recordId })).body, goal.body)
  assert.deepEqual(await call('get_proposal', { reviewId: saved.reviewId }), saved)
  const history = await call('get_review_handoff', { id: saved.reviewId })
  assert.equal(history.status, 'applied')
  assert.equal(history.turn, 'none')
  assert.match(history.reason, /automatically/)
  const notice = await human('get_review', { id: saved.reviewId })
  assert.equal(notice.rule, 'notify')
  assert.equal(notice.resultId, saved.recordId)
  assert.deepEqual(notice.decisions, [])
  await call('get_proposal', { reviewId: saved.reviewId }, true, limited)
  await call('get_review_handoff', { id: saved.reviewId }, true, limited)
  assert.equal((await call(propose, goal, false, limited)).status, 'waiting')

  const voice = { ...fact, section: 'guidelines', title: 'Voice', body: 'Be direct.', requestId: token() }
  const quiet = await call(propose, voice)
  assert.equal(quiet.status, 'applied')
  assert.deepEqual(await call(propose, voice), quiet)
  assert.equal(quiet.reviewId, undefined)
  assert.equal(quiet.reviewUrl, undefined)
  assert.equal((await call('get_record', { id: quiet.recordId })).body, voice.body)
  assert.deepEqual(
    (await call('list_my_reviews', { status: 'applied' })).reviews.map((r: Args) => r.id),
    [saved.reviewId],
  )
  await call(propose, { ...voice, id: quiet.recordId, baseVersion: 1, requestId: token() }, true)
  await call(propose, { ...voice, section: 'library', requestId: token() }, true)
  await call(propose, { ...voice, brandId: 'other', requestId: token() }, true)

  const id = held.reviewId
  const returned = await human('decide_review', {
    id,
    version: held.version,
    decision: 'changes_requested',
    comment: 'Which state?',
  })
  await human('set_review_policy', { version: 1, profile: 'inherit', goals: 'blocked' })
  assert.deepEqual(await call(propose, goal), saved)
  await call(propose, { ...goal, requestId: token() }, true)
  await call(propose, { ...voice, body: 'Changed' }, true)
  const revision = {
    ...fact,
    body: 'Portland, Oregon.',
    reviewId: id,
    version: returned.version,
    requestId: token(),
  }
  await call(propose, { ...revision, section: 'guidelines' }, true)
  const revised = await call(propose, revision)
  assert.equal(revised.reviewId, id)
  assert.equal(revised.status, 'waiting')
  const edited = await human('edit_review', { id, version: revised.version, body: 'Portland, OR.' })
  await human('set_review_policy', { version: 2, profile: 'blocked' })
  assert.equal((await human('get_review', { id })).approvalProgress.canApprove, false)
  await human('decide_review', { id, version: edited.version, decision: 'approved' }, 403)
  assert.match((await call('get_review_handoff', { id })).nextAction, /block/i)
  assert.equal((await call('get_proposal', { reviewId: id })).status, 'waiting')
  const declined = await human('decide_review', { id, version: edited.version, decision: 'declined' })
  assert.equal(declined.status, 'declined')
  const { brand } = await (
    await f.app.request(origin + '/api/brands/' + brandId, { headers: { cookie } })
  ).json()
  assert.deepEqual(
    brand.entries.map((e: Args) => e.id),
    [saved.recordId, quiet.recordId],
  )
  assert.equal(brand.entries[0].revisions[0].reviewId, saved.reviewId)
  assert.equal(brand.entries[1].revisions[0].reviewId, undefined)
  assert.equal(brand.events.filter((e: Args) => e.action === 'review.automatic').length, 2)
})

test('explicit full Brain consent works alongside proposals and survives OAuth refresh', async (t) => {
  const { begin, post, form, register, authorize, login, machine } = setup(t)
  const { client_id } = await register()
  const { url, verifier } = authorize(client_id)
  const flow = await begin(url)
  const { cookie, actorId } = await login(flow)
  const learning = { mode: 'suggest', corrections: true, results: false, policyVersion: 0 }
  const grant = { ...base, actorId, independent: true, briefs: true, outcomes: true, learning }
  const decision = { id: flow.id, allow: true, grant }
  await post('mcp/decide', { ...decision, grant: { ...grant, independent: false } }, cookie, 400)
  await post(
    'mcp/decide',
    { ...decision, grant: { ...grant, learning: { ...learning, corrections: false } } },
    cookie,
    400,
  )
  await post(
    'mcp/decide',
    { ...decision, grant: { ...grant, learning: { ...learning, includeCurrent: true } } },
    cookie,
    400,
  )
  await post('mcp/decide', { ...decision, grant: { ...grant, briefs: false } }, cookie, 400)
  const redirectUrl = new URL((await (await post('mcp/decide', decision, cookie)).json()).url)
  const tokens = await (
    await form('token', {
      grant_type: 'authorization_code',
      code: redirectUrl.searchParams.get('code')!,
      client_id,
      resource: endpoint,
      redirect_uri: redirect,
      code_verifier: verifier,
    })
  ).json()
  const sdk = await machine(tokens.access_token)
  const fullList = await sdk.listTools()
  assert.equal(fullList.nextCursor, undefined)
  assert.ok(fullList.tools.some((tool) => tool.name === 'update_brief' && tool.annotations?.destructiveHint))
  assert.match(sdk.getInstructions()!, /start_brief/)
  assert.match(sdk.getInstructions()!, /get_learning_setup/)
  const [{ id: brandId, learning: tip }] = (
    (await sdk.callTool({ name: 'list_brands' })).structuredContent as Args
  ).result
  assert.match(tip, /get_learning_setup/)
  const call = async (client: Client, name: string, args: Args = {}) => {
    const r = await client.callTool({ name, arguments: { brandId, ...args } })
    assert.ok(!r.isError, JSON.stringify(r.content))
    return r.structuredContent as Args
  }
  const { result } = await call(sdk, 'list_capabilities')
  const plan = await call(sdk, 'get_learning_setup')
  assert.equal(plan.mode, 'suggest')
  assert.equal(plan.status, 'ready')
  assert.equal(plan.task.intervalMinutes, 60)
  assert.ok(plan.task.prompt.includes(brandId))
  assert.match(plan.task.prompt, /claim_learning_task/)
  assert.equal((await call(sdk, 'list_learning_tasks')).pending, 0)
  for (const name of [
    'start_brief',
    'record_work_result',
    'record_signal',
    'list_my_briefs',
    'propose_record',
  ])
    assert.ok(result.includes(name))
  await post('tools/set_agent_autonomy', { brandId, requestId: token(), version: 0, enabled: true }, cookie)
  const human = async (name: string, args: Args) =>
    (await post('tools/' + name, { brandId, requestId: token(), ...args }, cookie)).json()
  const draft = await human('request_review', { title: 'Opening', body: 'My private draft.' })
  await human('decide_review', {
    id: draft.id,
    version: draft.version,
    decision: 'changes_requested',
    comment: 'Lead with the benefit.',
  })
  const queue = await call(sdk, 'list_learning_tasks')
  assert.equal(queue.pending, 1)
  const task = await call(sdk, 'claim_learning_task', {
    id: queue.tasks[0].id,
    version: queue.version,
    requestId: token(),
  })
  assert.equal(task.evidence.draft.feedback, 'Lead with the benefit.')
  const proposed = await call(sdk, 'update_learning_task', {
    action: 'propose',
    claimId: task.claimId,
    requestId: token(),
    title: 'Opening line',
    body: 'Lead with the reader benefit.',
    reason: 'The reviewer prefers direct openings.',
  })
  assert.equal(proposed.status, 'waiting')
  assert.equal(proposed.reviewUrl, origin + '/#/' + brandId + '/reviews/' + proposed.reviewId)
  assert.equal((await call(sdk, 'list_learning_tasks')).pending, 0)
  const fact = {
    section: 'profile',
    source: 'Owner',
    title: 'Recipe',
    body: 'Roasted by hand',
    requestId: 'recipe',
  }
  const saved = await call(sdk, 'propose_record', fact)
  assert.equal(saved.status, 'applied')
  assert.ok(saved.recordId)
  assert.equal(saved.reviewUrl, undefined)
  assert.deepEqual(await call(sdk, 'propose_record', fact), saved)
  await post('tools/set_agent_autonomy', { brandId, requestId: token(), version: 1, enabled: false }, cookie)
  const { id, version, generation } = await call(sdk, 'start_brief', { title: 'Launch', requestId: token() })
  const done = await call(sdk, 'update_brief', {
    id,
    version,
    generation,
    output: 'Ready',
    action: 'complete',
    requestId: token(),
  })
  assert.equal(done.status, 'completed')
  assert.ok(!done.reviewId)
  const renewed = await (
    await form('token', {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id,
      resource: endpoint,
    })
  ).json()
  await assert.rejects(sdk.listTools(), { code: 401 })
  const fresh = await machine(renewed.access_token)
  assert.deepEqual(await call(fresh, 'get_learning_setup'), plan)
  const [copy] = (await call(fresh, 'list_my_briefs', { id })).briefs
  assert.equal(copy.output, 'Ready')
})

test('one client can connect two bots without sharing credentials or claiming a URL twice', async (t) => {
  const { f, post, form, begin, register, authorize, login, machine } = setup(t)
  const { client_id } = await register()
  const initial = authorize(client_id)
  const first = await begin(initial.url)
  const { cookie, actorId } = await login(first)
  const session = cookie.split('; ')[1]
  async function approval(resource: string, agent: string, brandId?: string) {
    const request = brandId ? authorize(client_id) : initial
    const url = new URL(request.url)
    url.searchParams.set('resource', resource)
    const flow = brandId ? await begin(url.href) : first
    const signed = flow.cookie + '; ' + session
    const grant = { ...base, actorId, agent, ...(brandId && { brand: undefined, brandId }) }
    if (brandId) {
      await post(
        'mcp/decide',
        { allow: true, id: flow.id, grant: { ...grant, brandId: 'another' } },
        signed,
        403,
      )
    }
    const result = await post('mcp/decide', { allow: true, id: flow.id, grant }, signed)
    const code = new URL((await result.json()).url).searchParams.get('code')!
    return {
      client_id,
      code,
      code_verifier: request.verifier,
      resource,
      redirect_uri: redirect,
      grant_type: 'authorization_code',
    }
  }
  const universal = await (await form('token', await approval(endpoint, 'Universal'))).json()
  const sdk = await machine(universal.access_token)
  const [{ id: brandId }] = ((await sdk.callTool({ name: 'list_brands' })).structuredContent as Args).result
  const other = await f.t.run(({ db }) => db.insert('people', { name: 'Another account' }))
  const otherSession = (await establish(other)).split(';')[0]
  await post('mcp/dedicated', { brandId }, otherSession, 403)
  const reserve = async () => (await (await post('mcp/dedicated', { brandId }, cookie)).json()).url
  const a = await reserve(),
    b = await reserve()
  assert.notEqual(a, b)
  const expired = await reserve()
  await f.t.run(async ({ db }) => {
    const row = await db
      .query('tickets')
      .withIndex('key', (q) => q.eq('key', 'mcp-dedicated:' + expired))
      .unique()
    await db.patch(row!._id, { expires: Date.now() - 1 })
  })
  const request = new URL(authorize(client_id).url)
  request.searchParams.set('resource', expired)
  assert.equal((await f.app.request(request.href)).status, 400)
  const probe = async (resource: string, bearer = '') =>
    f.app.request(resource, { method: 'POST', headers: bearer ? { authorization: 'Bearer ' + bearer } : {} })
  const challenge = await probe(a)
  assert.equal(challenge.status, 401)
  const metadata = challenge.headers.get('www-authenticate')!.match(/resource_metadata="([^"]+)"/)![1]
  assert.equal((await (await f.app.request(metadata)).json()).resource, a)
  const code = await approval(a, 'Researcher', brandId)
  const duplicate = await approval(a, 'Duplicate', brandId)
  await form('token', { ...code, resource: b }, 400)
  const researcher = await (await form('token', code)).json()
  await form('token', duplicate, 400)
  const writer = await (await form('token', await approval(b, 'Writer', brandId))).json()
  const identity = async (resource: string, access: string) =>
    ((await (await machine(access, resource)).callTool({ name: 'whoami' })).structuredContent as Args).name
  assert.equal(await identity(a, researcher.access_token), 'Researcher')
  assert.equal(await identity(b, writer.access_token), 'Writer')
  for (const [url, access] of [
    [a, writer.access_token],
    [b, researcher.access_token],
    [endpoint, researcher.access_token],
    [a, universal.access_token],
  ]) {
    assert.equal((await probe(url, access)).status, 401)
  }
  const manual = await (await post('agents', { brandIds: [brandId], name: 'Manual' }, cookie)).json()
  assert.equal((await probe(a, manual.token)).status, 401)
  const refresh = { client_id, grant_type: 'refresh_token', refresh_token: researcher.refresh_token }
  await form('token', { ...refresh, resource: b }, 400)
  const renewed = await (await form('token', { ...refresh, resource: a })).json()
  assert.equal(await identity(a, renewed.access_token), 'Researcher')
  await form('revoke', { client_id, token: renewed.access_token })
  assert.equal((await probe(a, renewed.access_token)).status, 401)
  assert.equal(await identity(b, writer.access_token), 'Writer')
  await form('revoke', { client_id, token: writer.refresh_token })
  assert.equal((await probe(b, writer.access_token)).status, 401)
})
