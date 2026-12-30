import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { Hono } from 'hono'

// The opt-in database tests use private, disposable PostgreSQL containers.
test(
  'PostgreSQL serializes concurrent effects, restricts reads and fences paused agents',
  { skip: process.env.BRAIN_RECOVERY_TEST !== '1' },
  async (t) => {
    const password = randomBytes(32).toString('hex')
    const docker = (...args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, POSTGRES_PASSWORD: password },
      }).trim()
    const container = docker(
      'run',
      '-d',
      '--rm',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-p',
      '127.0.0.1::5432',
      '-e',
      'POSTGRES_PASSWORD',
      'postgres:17-alpine',
    )
    t.after(() => {
      docker('rm', '-f', container)
    })
    docker('exec', container, 'sh', '-ec', 'until pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done')
    const port = docker('port', container, '5432/tcp').match(/^127\.0\.0\.1:(\d+)$/)?.[1]
    assert.ok(port)
    process.env.DATABASE_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`
    const { sql, session, empty, insert, digest } = await import('../src/server/db')
    t.after(() => sql.end())
    assert.deepEqual(sql.options.host, ['127.0.0.1'])
    assert.deepEqual(sql.options.port, [Number(port)])
    const { migrate } = await import('../src/server/migrations')

    const { mountAgentPermissions } = await import('../src/server/agentPermissions')
    await sql.begin(migrate)
    const first = empty('First')
    const second = empty('Second')
    await sql`insert into people(id,name) values ('owner','Alice'),('other','Bob')`
    const cookie = 'brain=' + (await sql.begin((tx) => session(tx, { id: 'owner', name: 'Alice' })))
    const other = 'brain=' + (await sql.begin((tx) => session(tx, { id: 'other', name: 'Bob' })))
    for (const brand of [first, second]) await sql.begin((tx) => insert(tx, 'owner', brand))
    await sql`insert into credentials values(${digest('dbb_example')},'owner','worker','Worker',now()+interval '1 day')`
    await sql`insert into grants(agent,brand) values('worker',${first.id})`
    const app = new Hono()
    app.onError((err, c) => c.json({ error: err.message }, (err as any).status || 500))
    mountAgentPermissions(app)

    const { invoke } = await import('../src/server/tools')
    const { admit } = await import('../src/server/agentSafety')
    const worker = new Request('http://127.0.0.1/', { headers: { authorization: 'Bearer dbb_example' } })
    const brandId = first.id
    const control = async (action: string, version: number, expected = 200, cookieHeader = cookie) => {
      const res = await app.request('/api/agents/worker/safety', {
        method: 'POST',
        headers: { cookie: cookieHeader, 'content-type': 'application/json' },
        body: JSON.stringify({ action, brandId, version }),
      })
      assert.equal(res.status, expected, await res.text())
    }
    await sql.begin((tx) => admit(tx, digest('dbb_example')))
    await control('pause', 0, 403, other)
    const work = await invoke(worker, 'start_brief', { brandId, title: 'Review this', requestId: 'work' })
    await control('pause', 0)
    await assert.rejects(invoke(worker, 'get_context', { brandId }), { status: 401 })
    await control('resume', 0, 409)
    await control('resume', 1)
    await assert.rejects(
      invoke(worker, 'update_brief', {
        brandId,
        id: work.id,
        generation: work.generation,
        version: work.version,
        action: 'complete',
        output: 'Late',
        requestId: 'old',
      }),
      { status: 409 },
    )
    await control('bookOnly', 2)
    await assert.rejects(invoke(worker, 'list_work', { brandId }), { status: 403 })
    await assert.rejects(invoke(worker, 'list_assets', { brandId }), { status: 403 })
    await assert.rejects(invoke(worker, 'create_work', { brandId, title: 'No' }), { status: 403 })
    assert.equal((await invoke(worker, 'get_context', { brandId })).id, brandId)
    await invoke(worker, 'get_brief', { brandId, task: 'Use Book' })
    const tools = await invoke(worker, 'list_capabilities', { brandId })
    assert.ok(tools.includes('get_brief') && !tools.includes('list_assets'))
    await control('fullAccess', 3)
    await assert.rejects(invoke(worker, 'get_publish_handoff', { brandId }), { status: 403 })
    const review = (requestId: string, body = 'Draft') =>
      invoke(worker, 'request_review', { brandId, requestId, title: 'Summary', body })
    const copies = await Promise.all(Array.from({ length: 4 }, (_, i) => review('req' + i)))
    assert.equal(new Set(copies.map((x) => x.id)).size, 1)
    await assert.rejects(review('req0', 'Changed'), { status: 409 })
    const many = await Promise.allSettled(
      Array.from({ length: 14 }, (_, i) => review('other' + i, 'Other ' + i)),
    )
    assert.equal(many.filter((r) => r.status === 'fulfilled').length, 11)
    assert.ok(many.every((r) => r.status === 'fulfilled' || r.reason.status === 429))
    assert.equal((await review('req1')).id, copies[0].id)
    const rows = await sql`select units from agent_usage where bucket=${'review:brand:' + brandId}`
    assert.equal(Number(rows[0].units), 12)
    // A handoff is declared as a read, yet must serialize with edits and other consumers.
    const person = new Request('http://127.0.0.1/', { headers: { cookie } })
    await invoke(person, 'set_agent_autonomy', { brandId, enabled: true, version: 0 })
    await control('allowHandoff', 4)
    const claim = await invoke(worker, 'start_brief', {
      brandId,
      title: 'Handoff',
      requestId: 'handoff-start',
    })
    const done = await invoke(worker, 'update_brief', {
      brandId,
      id: claim.id,
      version: claim.version,
      generation: claim.generation,
      action: 'complete',
      output: 'Approved by current policy',
      requestId: 'handoff-complete',
    })
    const handoff = () =>
      invoke(worker, 'get_publish_handoff', { brandId, id: done.id, version: done.version })
    const deliveries = await Promise.all([handoff(), handoff()])
    assert.equal(deliveries.filter((r) => r.ready).length, 1)
    assert.equal(deliveries.find((r) => !r.ready).status, 'unconfirmed')
  },
)
