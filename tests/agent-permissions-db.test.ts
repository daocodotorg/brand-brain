import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { Hono } from 'hono'

// The opt-in database tests use private, disposable PostgreSQL containers.
test(
  'only the issuing owner can edit agent brands and stale edits fail',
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
    const { invoke } = await import('../src/server/tools')
    const { readBrand } = await import('../src/server/brandStore')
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
    const request = async (update?: object, headers: Record<string, string> = { cookie }, status = 200) => {
      const res = await app.request('/api/agents/worker/permissions', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ brandId: first.id, update }),
      })
      const json = (await res.json()) as any
      assert.equal(res.status, status, JSON.stringify(json))
      return json
    }
    const rotate = async (user: string) =>
      app.request('/api/agents/worker/rotate', {
        method: 'POST',
        headers: { cookie: user, 'content-type': 'application/json' },
        body: JSON.stringify({ brandId: first.id }),
      })
    assert.equal((await rotate(other)).status, 403)
    const res = await rotate(cookie)
    assert.equal(res.status, 200)
    const { token: replacement } = (await res.json()) as { token: string }
    assert.match(replacement, /^dbb_[\w-]{43}$/)
    const [stored] = await sql`select digest from credentials where agent='worker'`
    assert.equal(stored.digest, digest(replacement))
    assert.notEqual(stored.digest, digest('dbb_example'))
    const state = await request()
    assert.deepEqual(state.grant.brandIds, [first.id])
    const update = {
      version: state.version,
      grant: { ...state.grant, name: 'New name', brandIds: [first.id, second.id] },
    }
    await request(update, { cookie: other }, 403)
    await request(update, { authorization: 'Bearer ' + replacement }, 403)
    await request(update)
    await request(update, { cookie }, 409)
    const changed = await request()
    assert.equal(changed.grant.name, 'New name')
    assert.deepEqual(changed.grant.brandIds, [first.id, second.id].sort())
    const worker = new Request('http://127.0.0.1/', { headers: { authorization: 'Bearer ' + replacement } })
    const args = { brandId: second.id, title: 'Active work', requestId: 'start' }
    const claim = await invoke(worker, 'start_brief', args)
    await request({ version: changed.version, grant: state.grant })
    assert.deepEqual((await request()).grant, state.grant)
    await assert.rejects(invoke(worker, 'start_brief', args), { status: 403 })
    const snapshot = await sql.begin((tx) => readBrand(tx, second.id))
    assert.ok(snapshot)
    assert.equal(snapshot.work[0].id, claim.id)
    assert.equal(snapshot.work[0].claimantId, null)
    assert.equal(snapshot.work[0].generation, claim.generation + 1)
    assert.equal(snapshot.events[0].action, 'agent.revoked')
    assert.equal(snapshot.events.at(-1)?.action, 'agent.connected')
    // A restored grant cannot revive the old assignment or its receipt.
    await request(update)
    await assert.rejects(invoke(worker, 'start_brief', args), { status: 403 })
    assert.equal((await invoke(worker, 'get_context', { brandId: second.id })).id, second.id)
  },
)
