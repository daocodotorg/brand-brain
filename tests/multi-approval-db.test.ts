import assert from 'node:assert/strict'
import { readBrand } from '../src/server/brandStore'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { Hono } from 'hono'

// The opt-in database tests use private, disposable PostgreSQL containers.
test(
  'concurrent votes and membership changes share the brand write lock',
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
    const { sql, session, empty, insert, token } = await import('../src/server/db')
    t.after(() => sql.end())
    assert.deepEqual(sql.options.host, ['127.0.0.1'])
    assert.deepEqual(sql.options.port, [Number(port)])
    const { migrate } = await import('../src/server/migrations')
    const { invoke } = await import('../src/server/tools')
    const { acceptInvitation } = await import('../src/server/enroll')
    const { mountMembers } = await import('../src/server/members')
    await sql.begin(migrate)
    const brand = empty('Studio')
    const brandId = brand.id
    const person = async (id: string) => {
      await sql`insert into people(id,name) values(${id},${id})`
      const raw = await sql.begin((tx) => session(tx, { id, name: id }))
      return new Request('https://example.test', { headers: { cookie: 'brain=' + raw } })
    }
    const join = async (id: string, role = 'editor') => {
      const code = token()
      await sql`insert into invitations values(${code},${brandId},${role},now()+interval '1 day')`
      await sql.begin((tx) => acceptInvitation(tx, { id, name: id }, code))
    }
    const owner = await person('owner')
    const editor = await person('editor')
    await sql.begin((tx) => insert(tx, 'owner', brand))
    await join('editor')
    await invoke(owner, 'set_review_policy', { brandId, version: 0, approvals: 2 })
    const submit = () =>
      invoke(editor, 'request_review', {
        brandId,
        title: 'New price',
        body: 'Verify',
        record: { section: 'profile', title: 'Price', body: '$25' },
      })
    const approve = (actor: Request, id: string) =>
      invoke(actor, 'decide_review', { brandId, id, version: 1, decision: 'approved' })
    const { id } = await submit()
    const duplicates = await Promise.allSettled([approve(editor, id), approve(editor, id)])
    assert.equal(duplicates.filter((d) => d.status === 'fulfilled').length, 1)
    assert.ok(duplicates.some((d) => d.status === 'rejected' && d.reason.status === 409))
    const progress = async () => (await invoke(owner, 'get_review', { id, brandId })).approvalProgress
    assert.equal((await progress()).approved, 1)
    await join('editor') // Reusing an existing role must leave valid votes alone.
    assert.equal((await progress()).approved, 1)
    const app = new Hono()
    mountMembers(app)
    const removed = await app.request('/api/members/' + brandId + '/editor', {
      method: 'DELETE',
      headers: owner.headers,
    })
    assert.equal(removed.status, 200)
    assert.equal((await progress()).approved, 0)
    await assert.rejects(approve(editor, id), { status: 403 })
    await assert.rejects(approve(owner, id), { status: 409 })
    await join('editor', 'viewer')
    assert.equal((await progress()).round, 1)
    await join('editor')
    assert.equal((await progress()).round, 2)
    assert.equal((await progress()).approved, 0)

    const concurrent = await Promise.all([approve(editor, id), approve(owner, id)])
    assert.deepEqual(concurrent.map((r) => r.status).sort(), ['approved', 'waiting'])
    const state = await sql.begin((tx) => readBrand(tx, brandId))
    assert.ok(state)
    assert.equal(state.reviews[0].status, 'approved')
    assert.equal(state.reviews[0].decisions.length, 3)
    assert.equal(state.entries.length, 1)
    assert.equal(state.entries[0].revisions.length, 1)
  },
)
