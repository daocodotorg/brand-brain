import { randomInt, timingSafeEqual } from 'node:crypto'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import nodemailer from 'nodemailer'
import { z } from 'zod'
import { passwordHash, session, sql, token } from './db'
import { issueSession } from './enroll'

const address = z.string().trim().max(240).toLowerCase().pipe(z.email())
const requestCode = z.object({ email: address })
const submittedCode = requestCode.extend({ code: z.string().regex(/^\d{8}$/) })
const invalid = { error: 'Invalid or expired code. Request a new code and try again.' }

function configuration() {
  const from = address.safeParse(process.env.SMTP_FROM)
  const url = URL.parse(process.env.SMTP_URL ?? '')
  if (
    !from.success ||
    !url ||
    !['smtps:', 'smtp:'].includes(url.protocol) ||
    !url.hostname ||
    url.search ||
    url.hash ||
    !['', '/'].includes(url.pathname) ||
    url.port === '0' ||
    !!url.username !== !!url.password
  )
    return
  const secure = url.protocol === 'smtps:' || url.port === '465'
  try {
    return {
      from: from.data,
      options: {
        host: url.hostname.replace(/^\[|\]$/g, ''),
        port: Number(url.port || (secure ? 465 : 587)),
        auth: url.username
          ? { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) }
          : undefined,
        secure,
        requireTLS: !secure,
        tls: { rejectUnauthorized: true },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
        disableFileAccess: true,
        disableUrlAccess: true,
      },
    }
  } catch {
    return
  }
}

export function configuredEmail(): boolean {
  return !!configuration()
}

// Bind the scrypt verifier to the account so an address reassignment invalidates outstanding codes.
function hashCode(id: string, code: string, salt?: string) {
  return passwordHash(`email-login:${id}:${code}`, salt)
}

async function deliver(email: string, config: NonNullable<ReturnType<typeof configuration>>) {
  // A pending token has no '.' separator and cannot be used for login, even if the SMTP exchange fails.
  const pending = token()
  const [person] = await sql`
    with reserved as (
      insert into login_codes(email, digest, expires)
      select email, ${pending}, now() + interval '10 minutes' from people where email = ${email}
      on conflict (email) do update set
        digest = excluded.digest, expires = excluded.expires, attempts = 0, sent_at = excluded.sent_at
      where login_codes.sent_at <= now() - interval '1 minute'
      returning email
    )
    select id from people join reserved using (email)`
  if (!person) return
  const code = randomInt(100_000_000).toString().padStart(8, '0')
  const hash = await hashCode(person.id, code)
  await sendEmailCode(email, code, config)
  // Only activate after SMTP accepts the message. A delayed response cannot replace a newer code.
  await sql`update login_codes set digest = ${hash} where email = ${email} and digest = ${pending}`
}

async function verify(email: string, code: string) {
  const [row] = await sql`
    select c.digest, p.id from login_codes c join people p using (email)
    where c.email = ${email} and c.attempts < 5 and c.expires > now() and c.digest like '%.%'`
  // Do the same expensive operation for unknown, expired and consumed addresses, without locking a row.
  const computed = await hashCode(row?.id ?? 'unknown', code, row?.digest.split('.')[0])
  const valid =
    !!row &&
    computed.length === row.digest.length &&
    timingSafeEqual(Buffer.from(computed), Buffer.from(row.digest))
  return sql.begin(async (tx) => {
    // Competing attempts must still match the same live issuance after scrypt. Successful consumption
    // and session creation commit together. A wrong guess commits only the attempt count.
    const [person] = await tx`
      update login_codes c set attempts = c.attempts + 1,
        digest = case when ${valid} then '' else c.digest end
      from people p where c.email = ${email} and c.email = p.email and p.id = ${row?.id ?? null}
        and c.digest = ${row?.digest ?? null} and c.expires > clock_timestamp() and c.attempts < 5
      returning p.id, p.name`
    if (valid && person) return session(tx, { id: person.id, name: person.name })
  })
}

export function mountEmail(app: Hono): void {
  const config = configuration()
  let deliveries = 0
  let verifications = 0
  app.use(
    '/api/auth/email/*',
    bodyLimit({
      maxSize: 8192,
      onError: (c) => c.json({ error: 'Request exceeds the size limit.' }, 413),
    }),
  )
  app.post('/api/auth/email/start', async (c) => {
    if (!config) return c.json({ error: 'Email sign-in is unavailable.' }, 503)
    const input = requestCode.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: 'Enter an email address.' }, 400)
    // Do not expose account existence through request latency or delivery errors.
    if (deliveries < 16) {
      deliveries++
      void deliver(input.data.email, config)
        .catch(() =>
          console.error('Email sign-in delivery failed. Check the database and SMTP configuration.'),
        )
        .finally(() => {
          deliveries--
        })
    }
    return c.json({ ok: true })
  })
  app.post('/api/auth/email/verify', async (c) => {
    if (!config) return c.json({ error: 'Email sign-in is unavailable.' }, 503)
    const input = submittedCode.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json(invalid, 401)
    if (verifications >= 4) return c.json({ error: 'Try again in a moment.' }, 429)
    verifications++
    try {
      const raw = await verify(input.data.email, input.data.code)
      if (!raw) return c.json(invalid, 401)
      issueSession(c, raw)
      return c.json({ ok: true })
    } finally {
      verifications--
    }
  })
}

export async function sendEmailCode(email: string, code: string, config = configuration()) {
  if (!config) throw Object.assign(Error('Email sign-in is unavailable.'), { status: 503 })
  const transport = nodemailer.createTransport(config.options)
  await transport.sendMail({
    from: config.from,
    to: email,
    subject: 'Your Daoco Brand Brain sign-in code',
    text: [
      'Enter this code in Brand Brain to sign in.',
      '',
      code,
      '',
      'It expires in 10 minutes. Never share this code.',
      'If you did not request it, ignore this email.',
    ].join('\n'),
  })
}
