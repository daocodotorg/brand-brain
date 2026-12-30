import { existsSync } from 'node:fs'
import { z } from 'zod'

class RecoveryError extends Error {}

const inputError = 'Pipe one UTF-8 password of 12–256 characters to standard input.'
const databaseError = 'Set DATABASE_URL to a local PostgreSQL database or run inside the Compose app.'

async function readPassword() {
  if (process.stdin.isTTY) throw new RecoveryError(inputError)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 1026) throw new RecoveryError(inputError)
    chunks.push(chunk)
  }
  // Preserve spaces. Remove only one optional line terminator.
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let password: string
  try {
    password = decoder.decode(Buffer.concat(chunks)).replace(/\r?\n$/, '')
  } catch {
    throw new RecoveryError(inputError)
  }
  if (/[\r\n\0]/.test(password) || password.length < 12 || password.length > 256)
    throw new RecoveryError(inputError)
  return password
}

function target() {
  const args = process.argv.slice(2)
  const revoke = args.at(-1) === '--revoke-oauth'
  if (revoke) args.pop()
  if (args.length === 1) {
    const email = args[0].trim().toLowerCase()
    if (email.length <= 240 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { email, revoke }
  }
  if (args.length === 4 && args[0] === '--person-id' && args[2] === '--verified-email') {
    const id = z.uuid().safeParse(args[1].toLowerCase())
    const email = z.email().max(240).safeParse(args[3].trim().toLowerCase())
    if (id.success && email.success) return { id: id.data, email: email.data, revoke }
  }
  throw new RecoveryError(
    'Usage: node --import tsx scripts/recover.ts (EMAIL | --person-id UUID --verified-email EMAIL) [--revoke-oauth] < password-input',
  )
}

async function recover() {
  const { id, email, revoke } = target()
  const url = URL.parse(process.env.DATABASE_URL ?? '')
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.pathname.length < 2 ||
    url.search ||
    url.hash ||
    !(
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      (url.hostname === 'db' && existsSync('/run/db/password'))
    )
  )
    throw new RecoveryError(databaseError)

  const password = await readPassword()
  const { sql, passwordHash } = await import('../src/server/db')
  try {
    // Check the driver's effective target too, before it opens a connection.
    if (sql.options.host.length !== 1 || sql.options.host[0] !== url.hostname.replace(/[\[\]]/g, ''))
      throw new RecoveryError(databaseError)
    const hash = await passwordHash(password)
    return await sql.begin(async (tx) => {
      if (id && (await tx`SELECT 1 FROM people WHERE lower(email) = ${email}`).length)
        throw new RecoveryError('Another account already uses that address. Nothing changed.')
      const [person] = id
        ? await tx`UPDATE people SET password = ${hash}, email = ${email}
            WHERE id = ${id} AND email IS NULL RETURNING id`
        : await tx`UPDATE people SET password = ${hash} WHERE email = ${email} RETURNING id`
      if (!person)
        throw new RecoveryError(
          id ? 'The person ID is unknown or already has an email address.' : 'No account matches that email.',
        )
      const codes = await tx`DELETE FROM login_codes WHERE email = ${email}`
      await tx`DELETE FROM signins WHERE intent->>'kind' = 'link' AND intent->>'person' = ${person.id}`
      const identities = revoke
        ? await tx`DELETE FROM identities WHERE person = ${person.id} RETURNING provider`
        : await tx`SELECT provider FROM identities WHERE person = ${person.id}`
      const providers = identities
        .map(({ provider }) =>
          provider === 'google' ? 'Google' : provider === 'x' ? 'X' : 'unknown provider',
        )
        .sort()
      const sessions = await tx`DELETE FROM credentials WHERE person = ${person.id} AND agent IS NULL`
      return { person: person.id, revoked: sessions.count, codes: codes.count, providers, revoke }
    })
  } finally {
    await sql.end()
  }
}

try {
  const { person, revoked, codes, providers, revoke } = await recover()
  console.log(
    new Date().toISOString(),
    'Password reset for account',
    person,
    '— browser sessions revoked:',
    revoked,
  )
  console.log('Email code requests cleared:', codes)
  console.log(revoke ? 'OAuth links removed:' : 'OAuth links retained:', providers.join(', ') || 'none')
} catch (error) {
  // Connection errors can contain the URL or query parameters. Print only our own messages.
  console.error(
    error instanceof RecoveryError
      ? error.message
      : 'Recovery failed. Check the local database and app version.',
  )
  process.exitCode = 1
}
