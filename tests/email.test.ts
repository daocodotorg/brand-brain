import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import * as tls from 'node:tls'
import { Hono } from 'hono'

const integration = process.env.BRAIN_RECOVERY_TEST === '1'
const owner = 'owner@example.test'
let service: typeof import('../src/server/email')

let removeDatabase: (() => void) | undefined
after(() => removeDatabase?.())

before(async () => {
  // Never use the caller's database or SMTP server.
  process.env.DATABASE_URL = 'postgres://127.0.0.1:1/unused'
  process.env.PUBLIC_ORIGIN = 'https://brain.example.test'
  delete process.env.SMTP_URL
  delete process.env.SMTP_FROM
  if (integration) {
    const password = randomBytes(32).toString('hex')
    const docker = (...args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 60000,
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
    removeDatabase = () => {
      docker('rm', '-f', container)
    }
    docker('exec', container, 'sh', '-ec', 'until pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done')
    const port = docker('port', container, '5432/tcp').match(/^127\.0\.0\.1:(\d+)$/)?.[1]
    assert.ok(port)
    process.env.DATABASE_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`
  }
  service = await import('../src/server/email')
})

function client() {
  const app = new Hono()
  service.mountEmail(app)
  return (action: string, body: Record<string, unknown>) =>
    app.request('/api/auth/email/' + action, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    })
}

test('incomplete or unsafe configuration disables email. Invalid input never reaches SMTP', async () => {
  assert.equal(service.configuredEmail(), false)
  const disabled = client()
  assert.equal((await disabled('start', { email: owner })).status, 503)
  assert.equal((await disabled('verify', { email: owner, code: '00000000' })).status, 503)
  process.env.SMTP_FROM = 'login@example.test'
  for (const url of [
    'https://test.invalid',
    'smtp://test.invalid?ignoreTLS=true',
    'smtp://user@test.invalid',
    'smtps://u:%ZZ@test.invalid',
    'smtp://test.invalid/extra',
  ]) {
    process.env.SMTP_URL = url
    assert.equal(service.configuredEmail(), false)
  }
  process.env.SMTP_URL = 'smtp://127.0.0.1:1'
  assert.equal(service.configuredEmail(), true)
  const send = client()
  for (const email of ['foo', owner + ',extra@example.test', owner + '\r\nBcc:other@example.test']) {
    assert.equal((await send('start', { email })).status, 400)
  }
  for (const code of [12345678, '123456', '1234567a']) {
    assert.equal((await send('verify', { email: owner, code })).status, 401)
  }
  process.env.SMTP_FROM = 'login@example.test,other@example.test'
  assert.equal(service.configuredEmail(), false)
})

// Test the actual Nodemailer transport over TLS with a short-lived, loopback-only SMTP receiver.
async function smtp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'brain-mail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const key = join(dir, 'key.pem')
  const cert = execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      key,
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const trusted = tls.getCACertificates()
  tls.setDefaultCACertificates([cert])
  t.after(() => tls.setDefaultCACertificates(trusted))
  const received = { codes: [] as string[], recipients: [] as string[], reject: false }
  const server = tls.createServer({ cert, key: readFileSync(key) }, (socket) => {
    socket.write('220 test.example.test ESMTP\r\n')
    let data = false
    const lines = createInterface({ input: socket })
    lines.on('line', (line) => {
      if (data && line !== '.') {
        if (/^\d{8}$/.test(line)) received.codes.push(line)
        return
      }
      if (line === '.') {
        data = false
        socket.write(received.reject ? '554 unavailable\r\n' : '250 accepted\r\n')
      } else if (line === 'DATA') {
        data = true
        socket.write('354 enter message\r\n')
      } else if (line === 'QUIT') {
        socket.end('221 bye\r\n')
      } else {
        if (line.startsWith('RCPT TO:')) received.recipients.push(line.slice(8))
        socket.write('250 ok\r\n')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  process.env.SMTP_FROM = 'login@example.test'
  process.env.SMTP_URL = `smtps://127.0.0.1:${address.port}`
  return received
}

async function waitFor(check: () => Promise<boolean>) {
  const end = Date.now() + 8000
  while (!(await check())) {
    assert.ok(Date.now() < end, 'Timed out waiting for test SMTP or database')
    await delay(25)
  }
}

test(
  'TLS mail, account isolation, resend cooldown, attempts, expiry and single-use sessions',
  { skip: !integration },
  async (t) => {
    const mail = await smtp(t)
    const send = client()
    const { sql, authenticate } = await import('../src/server/db')
    const { migrate } = await import('../src/server/migrations')
    t.after(() => sql.end())
    assert.deepEqual(sql.options.host, ['127.0.0.1'])
    assert.equal(sql.options.port[0], Number(new URL(process.env.DATABASE_URL!).port))
    await sql.begin(migrate)
    await sql`insert into people(id,name,email,password) values('owner','Owner',${owner},NULL)`
    const start = async (email = owner) => {
      const response = await send('start', { email })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { ok: true })
    }
    const verify = (code: string, email = owner) => send('verify', { email, code })
    const current = async () => (await sql`select * from login_codes where email=${owner}`)[0]
    async function issue() {
      const before = mail.codes.length
      await sql`update login_codes set sent_at=now()-interval '61 seconds'`
      await Promise.all([start(owner.toUpperCase()), start(), start()])
      await waitFor(async () => mail.codes.length > before && !!(await current())?.digest.includes('.'))
      const code = mail.codes[before]
      assert.equal(mail.codes.length, before + 1)
      assert.match((await current()).digest, /^[\w-]{43}\.[0-9a-f]{128}$/)
      return code
    }

    await start('missing@example.test')
    const code = await issue()
    assert.deepEqual(mail.recipients, ['<' + owner + '>'])
    assert.equal((await sql`select email from login_codes`).length, 1)
    const [{ lifetime }] =
      await sql`select extract(epoch from expires - sent_at)::int as lifetime from login_codes`
    assert.equal(lifetime, 600)
    const unknown = await verify(code, 'missing@example.test')
    assert.equal(unknown.status, 401)
    const competing = await Promise.all([verify(code), verify(code)])
    assert.deepEqual(competing.map((r) => r.status).sort(), [200, 401])
    const success = competing.find((r) => r.ok)!
    assert.deepEqual(await success.json(), { ok: true })
    const cookie = success.headers.get('set-cookie')!
    for (const part of ['brain=', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=604800']) {
      assert.ok(cookie.includes(part))
    }
    const actor = await sql.begin((tx) =>
      authenticate(
        tx,
        new Request('https://brain.example.test', {
          headers: { cookie: cookie.split(';')[0] },
        }),
        true,
      ),
    )
    assert.equal(actor.id, 'owner')
    const replay = await verify(code)
    assert.equal(replay.status, 401)
    assert.deepEqual(await replay.json(), await unknown.json())
    await start()
    await delay(100)
    assert.equal((await current()).digest, '')

    const locked = await issue()
    const wrong = locked === '00000000' ? '11111111' : '00000000'
    for (let n = 0; n < 5; n++) assert.equal((await verify(wrong)).status, 401)
    assert.equal((await verify(locked)).status, 401)
    assert.equal((await current()).attempts, 5)
    const stale = await issue()
    await sql`update login_codes set expires = now() - interval '1 second'`
    assert.equal((await verify(stale)).status, 401)

    mail.reject = true
    await sql`update login_codes set sent_at=now()-interval '61 seconds'`
    const log = t.mock.method(console, 'error', () => {})
    await start()
    await waitFor(async () => log.mock.callCount() === 1)
    assert.equal(mail.codes.length, 4)
    assert.equal((await verify(mail.codes[3])).status, 401)
    assert.equal((await sql`select * from credentials`).length, 1)
  },
)
