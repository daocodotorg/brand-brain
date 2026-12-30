import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { brandBytes } from '../src/domain/storage'
import { empty } from '../src/domain/empty'
import { readBrand } from '../src/server/brandStore'
import { exportBrand, importBrand } from '../src/server/archive'
import { migrate } from '../src/server/migrations'
import { context, tools } from '../src/server/catalog'
import type { Brand } from '../src/domain/types'

test(
  'PostgreSQL brand item migration and concurrent operations',
  {
    skip: process.env.BRAIN_RECOVERY_TEST !== '1',
  },
  async (t) => {
    const password = randomUUID()
    const docker = (...args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, POSTGRES_PASSWORD: password },
      }).trim()
    const container = docker(
      'run',
      '--rm',
      '-d',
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
    const { sql, session, digest, scope, persist, insert } = await import('../src/server/db')
    t.after(() => sql.end())
    assert.deepEqual(sql.options.host, ['127.0.0.1'])
    assert.deepEqual(sql.options.port, [Number(port)])
    const { invoke } = await import('../src/server/tools')
    const legacy = empty('Écriture')
    const id = legacy.id
    const actor = { id: 'owner', name: 'Owner', role: 'owner', kind: 'person' } as const
    const ctx = context(legacy, actor)
    const goal = tools.save_record.run(ctx, { title: 'Goal', section: 'goals', body: 'Reach 25 people.' })
    tools.save_record.run(ctx, {
      id: goal.id,
      baseVersion: goal.version,
      title: 'Future',
      section: 'profile',
      effectiveFrom: '2100-01-01',
      body: 'Scheduled',
    })
    tools.save_record.run(ctx, { section: 'guidelines', title: 'Style', body: '📝'.repeat(2000) })
    tools.record_signal.run(ctx, {
      title: 'Survey',
      body: 'A response',
      externalId: 'sample',
      source: 'Local',
    })
    // Old imports can contain keys larger than a PostgreSQL index tuple.
    const source = empty('Imported data')
    const externalId = randomBytes(4096).toString('hex')
    source.entries.push({
      id: randomUUID(),
      section: 'learnings',
      title: 'Import',
      body: 'Observation',
      source: 'Survey',
      version: 1,
      signal: { externalId, observedAt: ctx.now, expiresAt: '2100-01-01T00:00:00.000Z' },
    })
    legacy.entries.push(...source.entries)
    for (let i = 0; i < 3; i++) tools.queue_brief.run(ctx, { prompt: 'Legacy ' + i })
    for (let i = 0; i < 105; i++) ctx.event('example', String(i))
    legacy.version = 99
    legacy.assets.push({ id: 'file', key: 'local', size: 234, name: 'file', type: 'text/plain' })
    const load = async () => {
      const b = await sql.begin((tx) => readBrand(tx, id))
      assert.ok(b)
      return b
    }
    const logicalBytes = async (b: Brand) => {
      const [sizes] =
        await sql`select (greatest(0,entries-1)+greatest(0,work-1)+greatest(0,events-1))::float8 as bytes
      from brand_totals where brand=${id}`
      assert.equal(brandBytes({ ...b, entries: [], work: [], events: [] }) + sizes.bytes, brandBytes(b))
    }
    await t.test(
      'upgrade is atomic, repeatable and preserves order, UTF-8, dates, IDs and history',
      async () => {
        await sql`create table brands(id text primary key, state jsonb not null)`
        await sql`insert into brands values(${id},${sql.json(legacy as any)}),('z',${sql.json({ id: 'bad' })})`
        await assert.rejects(sql.begin(migrate), /Inconsistent stored brand/)
        const [saved] = await sql`select state,to_regclass('brand_items') as items from brands where id=${id}`
        assert.equal(saved.items, null)
        const expected = JSON.parse(JSON.stringify(legacy))
        assert.deepEqual(saved.state, expected)
        await sql`delete from brands where id='z'`
        await Promise.all([sql.begin(migrate), sql.begin(migrate)])
        await sql.begin(migrate)
        assert.deepEqual(await load(), expected)
        await logicalBytes(await load())
        const [large] =
          await sql`select pg_column_compression(body) as method from brand_items where brand=${id} and body->>'title'='Style'`
        assert.equal(large.method, 'lz4')
      },
    )
    await sql`insert into people(id,name) values('owner','Owner')`
    await sql`insert into access values('owner',${id},'owner')`
    await t.test('an imported signal can have a longer external ID than a new observation', async () => {
      const data = await exportBrand(source, async () => assert.fail('No files expected'))
      const copy = await importBrand(data, randomUUID(), async () => assert.fail('No files expected'))
      await sql.begin((tx) => insert(tx, actor.id, copy))
      const saved = await sql.begin((tx) => readBrand(tx, copy.id))
      assert.equal(saved?.entries[0].signal.externalId, externalId)
    })
    const cookie = await sql.begin((tx) => session(tx, actor))
    const req = (headers: Record<string, string>) => new Request('http://127.0.0.1/', { headers })
    const owner = req({ cookie: 'brain=' + cookie })
    async function agent(name: string) {
      const raw = randomUUID()
      await sql`insert into credentials values(${digest(raw)},'owner',${name},${name},now()+interval '1 day')`
      await sql`insert into grants(agent,brand) values(${name},${id})`
      return req({ authorization: 'Bearer ' + raw })
    }
    const a = await agent('one'),
      b = await agent('two')
    const call = (r: Request, name: string, args: Record<string, unknown> = {}) =>
      invoke(r, name, { brandId: id, ...args })
    await t.test(
      'focused projections preserve scheduled goals, cursor boundaries and brief eligibility',
      async () => {
        const snapshot = await load()
        assert.deepEqual(await call(a, 'get_context'), tools.get_context.run(context(snapshot, actor), {}))
        assert.equal((await call(a, 'get_context')).goals[0].title, 'Goal')
        const first = await call(a, 'get_activity')
        assert.deepEqual(first, snapshot.events.slice(0, 50))
        assert.deepEqual(
          await call(a, 'get_activity', { before: first.at(-1)!.id }),
          snapshot.events.slice(50, 100),
        )
        await assert.rejects(call(a, 'get_activity', { before: 'missing' }), /Unknown event cursor/)
        const parent = snapshot.work[0]
        await call(owner, 'create_work', { title: 'step', parentId: parent.id })
        assert.deepEqual(await call(a, 'list_briefs', { id: parent.id }), [])
        await assert.rejects(call(a, 'claim_brief', { id: parent.id, version: parent.version }), {
          status: 409,
        })
      },
    )
    await t.test(
      'different rows proceed independently, repeated requests and contested claims commit once',
      async () => {
        const [first, second] = (await load()).work.filter((w) => w.brief).slice(-2)
        await sql.begin(async (tx) => {
          await tx`set local idle_in_transaction_session_timeout='5s'`
          await tx`select id from brand_items where brand=${id} and kind='work' and id=${first.id} for update`
          const claim = await call(a, 'claim_brief', {
            id: second.id,
            version: second.version,
            requestId: 'independent',
          })
          assert.equal(claim.status, 'claimed')
        })
        const attempts = await Promise.allSettled(
          [a, b].map((r) => call(r, 'claim_brief', { id: first.id, version: first.version })),
        )
        assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1)
        assert.ok(attempts.some((x) => x.status === 'rejected' && x.reason.status === 409))
        const args = { title: 'Private task', requestId: 'same' }
        const responses = await Promise.all(Array.from({ length: 8 }, () => call(a, 'start_brief', args)))
        assert.equal(new Set(responses.map((c) => c.id)).size, 1)
        await assert.rejects(call(a, 'start_brief', { ...args, title: 'Changed' }), { status: 409 })
        const { id: workId, version, generation } = responses[0]
        const finish = {
          id: workId,
          version,
          generation,
          action: 'complete',
          output: 'résumé ✅',
          bookRefs: [goal.id + '@' + goal.version],
          requestId: 'finish',
        }
        const done = await Promise.all([call(a, 'update_brief', finish), call(a, 'update_brief', finish)])
        assert.deepEqual(done[0], done[1])
        assert.equal(done[0].status, 'completed')
        assert.equal((await load()).work.filter((w) => w.id === workId).length, 1)
        const mine = await call(a, 'list_my_briefs', { id: ' ' + workId + ' ' })
        assert.equal(mine.briefs[0].output, finish.output)
        assert.deepEqual(mine.briefs[0].bookRefs, finish.bookRefs)
        assert.equal(mine.briefs[0].sourceIssue, undefined)
        assert.deepEqual((await call(b, 'list_my_briefs', { id: workId })).briefs, [])
        const full = await load()
        const projected = await call(a, 'get_brief', { task: 'Legacy and Private task' })
        const reference = context(full, actor)
        reference.now = projected.knownAt
        assert.deepEqual(projected, tools.get_brief.run(reference, { task: projected.task }))
        await logicalBytes(full)
      },
    )
    await t.test(
      'parallel signals preserve source identity, revision history, versions and exact quota',
      async () => {
        const start = await load()
        const signal = { title: 'Survey', source: 'Local', externalId: 'sample' }
        const changes = Array.from({ length: 12 }, (_, i) =>
          call(i % 2 ? a : b, 'record_signal', { ...signal, body: '📝 ' + i }),
        )
        changes.push(call(a, 'record_signal', { ...signal, source: 'Other', body: 'Another source' }))
        await Promise.all(changes)
        const end = await load()
        assert.equal(end.version, start.version + 13)
        assert.equal(end.events.length, start.events.length + 13)
        assert.equal(end.entries.length, start.entries.length + 1)
        assert.equal(end.entries.find((e) => e.source === 'Local')?.version, 13)
        await logicalBytes(end)
        const write = (offset: number) =>
          sql.begin(async (tx) => {
            const { brand, edit } = await scope(tx, { ...actor, person: actor.id }, id, true)
            context(brand, actor).event('test', 'é🎨')
            const capacity = brandBytes({ ...brand, version: brand.version + 1 }) + offset
            await persist(tx, brand, { edit, capacity })
          })
        await assert.rejects(write(-1), { status: 413 })
        assert.deepEqual(await load(), end)
        await write(0)
        await logicalBytes(await load())
      },
    )
    await t.test('signals without external IDs still deduplicate on the full observation', async () => {
      const args = { source: '記'.repeat(1900), title: 'Feedback', body: 'A response' }
      const replies = await Promise.all([
        call(a, 'record_signal', args),
        call(b, 'record_signal', { ...args, externalId: '', source: ' ' + args.source }),
      ])
      assert.equal(replies[0].id, replies[1].id)
      assert.deepEqual(replies.map((r) => r.status).sort(), ['saved', 'unchanged'])
      const distinct = await call(b, 'record_signal', { ...args, body: 'Different' })
      assert.notEqual(distinct.id, replies[0].id)
      await logicalBytes(await load())
    })
    await t.test('two writers cannot spend the same remaining quota', async () => {
      const start = await load()
      const expected = structuredClone(start)
      context(expected, actor).event('test', 'é🎨')
      expected.version++
      const capacity = brandBytes(expected)
      const attempts = await Promise.allSettled(
        ['left', 'right'].map((source) =>
          sql.begin(async (tx) => {
            const { brand, edit } = await scope(tx, { ...actor, person: actor.id }, id, true, {
              kind: 'signal',
              source,
              externalId: 'quota',
            })
            context(brand, actor).event('test', 'é🎨')
            await persist(tx, brand, { edit, capacity })
          }),
        ),
      )
      assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1)
      assert.ok(attempts.some((r) => r.status === 'rejected' && r.reason.status === 413))
      const after = await load()
      assert.equal(after.version, expected.version)
      assert.equal(after.events.length, expected.events.length)
      assert.equal(brandBytes(after), capacity)
      await logicalBytes(after)
    })
    await t.test('a required review transitions exactly once, including a duplicate completion', async () => {
      await call(owner, 'set_personal_review', { version: 0, mode: 'require' })
      const { id, version, generation } = await call(a, 'start_brief', {
        title: 'Requires a person',
        requestId: 'review',
      })
      const finish = { id, version, generation, action: 'complete', output: 'Draft', requestId: 'submit' }
      const first = await call(a, 'update_brief', finish)
      assert.ok(first.reviewId)
      assert.deepEqual(await call(a, 'update_brief', finish), first)
      const snapshot = await load()
      assert.equal(snapshot.reviews.filter((r) => r.workId === id).length, 1)
      assert.equal(snapshot.work.find((w) => w.id === id)?.status, 'open')
      await logicalBytes(snapshot)
    })
    await t.test('revocation removes scope even for a previously issued receipt', async () => {
      // Hold the exclusive brand lock until the writer is waiting after its first permission check.
      let pending!: Promise<void>
      await sql.begin(async (tx) => {
        await tx`select id from brands where id=${id} for update`
        pending = assert.rejects(call(a, 'start_brief', { title: 'Waiting', requestId: 'waiting' }), {
          status: 403,
        })
        const deadline = Date.now() + 3000
        while (
          !(await tx`select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`)
            .length
        ) {
          assert.ok(Date.now() < deadline, 'writer did not wait for the brand lock')
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        await tx`delete from grants where agent='one' and brand=${id}`
      })
      await pending
      assert.ok(!(await load()).work.some((w) => w.title === 'Waiting'))
      await assert.rejects(call(a, 'start_brief', { title: 'Private task', requestId: 'same' }), {
        status: 403,
      })
      await assert.rejects(call(a, 'get_context'), { status: 403 })
      assert.equal((await call(b, 'get_context')).id, id)
    })
  },
)
