// No app checkout credentials or cloud CLI login are used by this installer.
// All administrative commands run on a private Docker network.
import { spawnSync } from 'node:child_process'
import { randomBytes, randomInt, createHash } from 'node:crypto'
import { existsSync, writeFileSync, readFileSync, rmSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const [action, raw, size, ...extra] = process.argv.slice(2)
const test = action === 'test'
const base = fileURLToPath(new URL('../deploy/convex/', import.meta.url))
const project = test ? 'brain-cvx-test-' + randomBytes(8).toString('hex') : 'brain-convex'
const directory = test ? mkdtempSync(join(tmpdir(), project)) : base
const file = join(directory, '.env')
const digest = (value) => createHash('sha256').update(value).digest('hex')
const env = { ...process.env, COMPOSE_DISABLE_ENV_FILE: '1' }
for (const key in env)
  if (key.startsWith('LOCAL_') || (key.startsWith('COMPOSE_') && key !== 'COMPOSE_DISABLE_ENV_FILE'))
    delete env[key]

function compose(args, input) {
  const result = spawnSync(
    'docker',
    ['compose', '--project-name', project, '--env-file', file, '-f', join(base, 'compose.yaml'), ...args],
    { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] },
  )
  if (result.status !== 0) throw Error('Docker Compose failed at ' + args[0] + '.')
  return result.stdout.trim()
}

function admin(...args) {
  const key = compose(['exec', '-T', 'backend', './generate_admin_key.sh'])
  if (!key || /[\r\n]/.test(key)) throw Error('Could not generate a local Convex admin key.')
  compose(['run', '--rm', '--no-deps', '-T', 'admin', ...args], key + '\n')
}

function invite(email) {
  const token = randomBytes(32).toString('base64url')
  admin('invite', JSON.stringify({ address: digest(email), hash: digest(token) }))
  return token
}
function storage(brandId, totalGiB) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(brandId ?? '') || !Number.isSafeInteger(totalGiB) || totalGiB <= 0)
    throw Error('Supply a brand ID and a new total in whole GiB.')
  admin('storage', JSON.stringify({ brandId, totalGiB }))
  console.log('Storage for %s is now %d GiB.', brandId, totalGiB)
}
function code(email) {
  return compose([
    'exec',
    '-T',
    'web',
    'node',
    '--import',
    'tsx',
    'scripts/convex-selfhost-web.ts',
    'code',
    email,
  ])
}

function start() {
  if (!existsSync(file)) {
    const port = test ? randomInt(35000, 59000) : 34895
    writeFileSync(
      file,
      [
        'LOCAL_PORT=' + port,
        'LOCAL_ORIGIN=http://127.0.0.1:' + port,
        'LOCAL_INBOX=1',
        'LOCAL_GATEWAY=' + randomBytes(32).toString('hex'),
        'LOCAL_AUTH_SECRET=' + randomBytes(32).toString('hex'),
        '',
      ].join('\n'),
      { flag: 'wx', mode: 0o600 },
    )
  }
  const config = parseEnv(readFileSync(file, 'utf8'))
  const { LOCAL_ORIGIN: origin, LOCAL_PORT: port } = config
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw Error('Choose a valid LOCAL_PORT.')
  if (
    origin !== 'http://127.0.0.1:' + port &&
    (config.LOCAL_INBOX !== '0' || !origin?.startsWith('https://') || new URL(origin).origin !== origin)
  )
    throw Error('Set a loopback origin matching LOCAL_PORT, or HTTPS with LOCAL_INBOX=0.')
  compose(['build', '--quiet', 'web'])
  compose(['up', '-d', '--wait', 'backend'])
  admin('deploy')
  compose(['up', '--no-build', '--wait', '-d', 'web'])
  return origin
}

try {
  if (test) {
    const { smoke } = await import('../deploy/convex/smoke.mjs')
    await smoke({ origin: start(), compose, invite, code, storage })
  } else if (action === 'up') {
    const origin = start()
    console.log('Sign in at ' + origin + ' or join a brand at ' + origin + '/#join')
    console.log('To create your own Brain, run bun run self-host:convex setup YOUR_EMAIL')
    console.log('Enter the private setup code at ' + origin + '/#start')
  } else if (action === 'stop') {
    compose(['down'])
  } else if (action === 'storage' && !extra.length) {
    storage(raw, Number(size))
  } else if (action === 'setup' || action === 'invite' || action === 'code') {
    const email = raw?.trim().toLowerCase()
    if (!email || email.length > 240 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
      throw Error('Supply an email.')
    console.log(action === 'code' ? code(email) : invite(email))
  } else {
    throw Error('Use up, setup <email>, code <email>, storage <brand-id> <total-GiB>, stop or test.')
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
} finally {
  if (test) {
    try {
      if (existsSync(file)) compose(['down', '--volumes', '--rmi', 'local'])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
}
