import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'

const owner = 'owner@example.com'
const secret = '  practice 🕊 password  '
const unused = 'postgres://127.0.0.1:1/unused'

function run(url: string, input: string | Buffer, args = [owner]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/recover.ts', ...args], {
    input,
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, DATABASE_URL: url },
  })
  assert.ifError(result.error)
  assert.ok(
    ![secret, 'private-db-password', 'private-provider-id', 'private-code-verifier', url]
      .filter(Boolean)
      .some((value) => result.stdout.includes(value) || result.stderr.includes(value)),
    'Sensitive data in command output',
  )
  return result
}

test('rejects password arguments, multi-line, invalid UTF-8 and out-of-bounds stdin before connecting', () => {
  const extra = run(unused, '', [owner, secret])
  assert.equal(extra.status, 1)
  assert.match(extra.stderr, /Usage/)
  for (const bad of ['too short', 'a'.repeat(257), secret + '\nsecond line', Buffer.from([0xff])]) {
    const response = run(unused, bad)
    assert.equal(response.status, 1)
    assert.match(response.stderr, /standard input/)
  }
})

test('requires an explicit person UUID and a single verified address for an account without email', () => {
  for (const args of [
    ['--person-id', randomUUID()],
    ['--verified-email', owner],
    ['--person-id', 'not-an-id', '--verified-email', owner],
    ['--person-id', randomUUID(), '--verified-email', owner + ',another@example.com'],
    [owner, '--revoke-oauth', '--revoke-oauth'],
  ]) {
    const invalid = run(unused, secret, args)
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /Usage/)
  }
})

test('requires an explicit local database and hides credential-bearing errors', () => {
  for (const url of [
    '',
    'postgres://user:private-db-password@other.invalid/brain',
    unused + '?host=other.invalid',
  ]) {
    const result = run(url, secret)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /local PostgreSQL/)
  }
  const unreachable = run('postgres://user:private-db-password@127.0.0.1:1/unused', secret)
  assert.equal(unreachable.status, 1)
  assert.match(unreachable.stderr, /Recovery failed/)
})

// Opt in with BRAIN_RECOVERY_TEST=1. Never run against an operator-provided database.
test(
  'reset commits together with revocation of only the affected browser sessions',
  {
    skip: process.env.BRAIN_RECOVERY_TEST !== '1',
  },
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
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`
    process.env.DATABASE_URL = url
    const { migrate } = await import('../src/server/migrations')
    const { sql, createPerson, login, session, digest } = await import('../src/server/db')
    t.after(() => sql.end())
    assert.deepEqual(sql.options.host, ['127.0.0.1'])
    assert.deepEqual(sql.options.port, [Number(port)])
    await sql.begin(migrate)

    const old = 'temporary local password'
    const noEmail = { id: randomUUID(), name: 'Former X-only user' }
    const verified = 'recovered@example.test'
    const recoverById = (id: string, email: string) => ['--person-id', id, '--verified-email', email]
    const person = await sql.begin(async (tx) => {
      const a = await createPerson(tx, { name: 'Owner', email: owner, password: old })
      const b = await createPerson(tx, { name: 'Second', email: 'second@example.com', password: old })
      await tx`INSERT INTO people VALUES (${noEmail.id},${noEmail.name},NULL,NULL)`
      await tx`INSERT INTO identities VALUES ('google','private-provider-id-1',${a.id}),
        ('x','private-provider-id-2',${a.id}), ('x','private-provider-id-3',${noEmail.id}),
        ('google','private-provider-id-4',${b.id})`
      await tx`INSERT INTO login_codes(email,digest,expires)
        SELECT email, 'private-code-verifier', now()+interval '10 minutes'
        FROM people WHERE email IS NOT NULL`
      await tx`INSERT INTO signins SELECT id, 'google', 'browser','verifier','nonce',
        jsonb_build_object('kind', 'link', 'person', id), now()+interval '10 minutes' FROM people`
      const raw = await session(tx, a)
      await session(tx, a)
      await session(tx, b)
      await tx`INSERT INTO credentials VALUES ('digest', ${a.id}, 'agent', 'Agent', now() + interval '1 day')`
      await tx`CREATE TABLE blocker (session text REFERENCES credentials(digest))`
      await tx`INSERT INTO blocker VALUES (${digest(raw)})`
      return a
    })
    const unknown = run(url, secret, ['missing@example.com'])
    assert.equal(unknown.status, 1)
    assert.match(unknown.stderr, /No account/)

    // A foreign key prevents one deletion. The password update must roll back as well.
    assert.equal(run(url, secret, [owner, '--revoke-oauth']).status, 1)
    assert.deepEqual(await login(owner, old), person)
    assert.equal((await sql`SELECT * FROM credentials`).length, 4)
    assert.equal((await sql`SELECT * FROM identities`).length, 4)
    assert.equal((await sql`SELECT * FROM login_codes`).length, 2)
    assert.equal((await sql`SELECT * FROM signins`).length, 3)
    await sql`DROP TABLE blocker`

    const result = run(url, secret + '\r\n', [owner.toUpperCase()])
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.stdout.includes(person.id))
    assert.match(result.stdout, /revoked: 2/)
    assert.match(result.stdout, /OAuth links retained: Google, X/)
    assert.match(result.stdout, /Email code requests cleared: 1/)
    assert.equal((await sql`SELECT * FROM identities`).length, 4)
    assert.equal((await sql`SELECT * FROM signins WHERE state=${person.id}`).length, 0)
    assert.equal((await sql`SELECT * FROM signins`).length, 2)
    assert.deepEqual(
      (await sql`SELECT email FROM login_codes`).map((r) => r.email),
      ['second@example.com'],
    )
    await assert.rejects(login(owner, old))
    assert.deepEqual(await login(owner, secret), person)
    const remaining = await sql`SELECT name FROM credentials ORDER BY name`
    assert.deepEqual(
      remaining.map((r) => r.name),
      ['Agent', 'Second'],
    )

    const colliding = run(url, secret, [...recoverById(noEmail.id, owner.toUpperCase()), '--revoke-oauth'])
    assert.equal(colliding.status, 1)
    assert.match(colliding.stderr, /already uses/)
    const retargeted = run(url, secret, recoverById(person.id, verified))
    assert.equal(retargeted.status, 1)
    assert.match(retargeted.stderr, /already has an email/)
    assert.equal(run(url, secret, recoverById(randomUUID(), verified)).status, 1)
    assert.equal(
      (await sql`SELECT id FROM people WHERE email is null and password is null`)[0].id,
      noEmail.id,
    )
    assert.equal((await sql`SELECT * FROM identities`).length, 4)
    await sql.begin(async (tx) => {
      await session(tx, noEmail)
      await tx`INSERT INTO login_codes(email, digest, expires) VALUES(${verified},'private-code-verifier',now())`
    })
    const restored = run(url, secret, recoverById(noEmail.id, verified.toUpperCase()))
    assert.equal(restored.status, 0, restored.stderr)
    assert.match(restored.stdout, /OAuth links retained: X/)
    assert.match(restored.stdout, /revoked: 1/)
    assert.equal((await sql`SELECT * FROM login_codes WHERE email=${verified}`).length, 0)
    assert.deepEqual(await login(verified, secret), noEmail)

    const revoked = run(url, secret, [owner, '--revoke-oauth'])
    assert.equal(revoked.status, 0, revoked.stderr)
    assert.match(revoked.stdout, /OAuth links removed: Google, X/)
    assert.equal((await sql`SELECT * FROM identities where person=${person.id}`).length, 0)
    assert.equal((await sql`SELECT * FROM identities`).length, 2)
    assert.equal((await sql`SELECT * FROM credentials`).length, 2)
    assert.deepEqual(await login(owner, secret), person)
  },
)
