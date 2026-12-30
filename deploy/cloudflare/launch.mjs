// Create a named Tunnel once, then reuse its connector token on this Docker host.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const [mode, host = mode === '--dry-run' ? 'brain.example.com' : '', ...ids] = process.argv.slice(2)
const [account, zone] = ids
if (
  !['--dry-run', '--launch', '--start', '--stop'].includes(mode) ||
  ids.length !== (mode === '--launch' ? 2 : 0) ||
  ids.some((id) => !/^[a-f0-9]{32}$/i.test(id)) ||
  host.length > 253 ||
  !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
) {
  console.error(
    'Usage: node deploy/cloudflare/launch.mjs --dry-run | --launch HOST ACCOUNT_ID ZONE_ID < api-token | --start HOST | --stop HOST',
  )
  process.exit(2)
}

const dir = join(homedir(), '.config', 'daoco-brand-brain')
const token = join(dir, host + '.token')
const origin = 'https://' + host
const compose = (...args) =>
  execFileSync('docker', ['compose', '-f', 'compose.yaml', '-f', 'deploy/cloudflare/compose.yaml', ...args], {
    cwd: join(import.meta.dirname, '../..'),
    env: {
      ...process.env,
      PUBLIC_ORIGIN: origin,
      CONNECTOR_TOKEN_FILE: token,
      CONNECTOR_USER: process.getuid() + ':' + process.getgid(),
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })

compose('config', '--quiet')
if (mode === '--dry-run') {
  console.log(
    'Compose validated. Would publish ' +
      origin +
      ' via a named tunnel to http://app:3000. No API calls made.',
  )
} else if (mode === '--stop') {
  compose('stop', 'tunnel')
} else {
  if (mode === '--launch') await provision()
  if (!existsSync(token)) throw Error('Missing connector token at ' + token)
  compose('up', '--build', '--wait', '-d')
  console.log('Check', origin + '/health', 'after the tunnel connects.')
}

async function provision() {
  if (existsSync(token)) throw Error('Connector already exists. Use --start ' + host)
  if (process.stdin.isTTY) throw Error('Redirect the API token from a private file.')
  const secret = readFileSync(0, 'utf8').trim()
  if (!secret || /\s/.test(secret)) throw Error('Expected one API token on stdin.')
  async function api(method, path, body) {
    const response = await fetch('https://api.cloudflare.com/client/v4/' + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await response.json()
    if (!response.ok || !data.success)
      throw Error(
        'Cloudflare ' +
          method +
          ' ' +
          path +
          ' failed (' +
          response.status +
          '). Check permissions and inspect any partially created resources.',
      )
    return data.result
  }
  const dns = 'zones/' + zone + '/dns_records'
  const tunnels = 'accounts/' + account + '/cfd_tunnel'
  if ((await api('GET', dns + '?name=' + host)).length) throw Error('Use an unused DNS hostname.')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tunnel = await api('POST', tunnels, { name: 'brain-' + host, config_src: 'cloudflare' })
  console.log('Created tunnel', tunnel.id)
  writeFileSync(token, tunnel.token, { flag: 'wx', mode: 0o600 })
  await api('PUT', tunnels + '/' + tunnel.id + '/configurations', {
    config: { ingress: [{ hostname: host, service: 'http://app:3000' }, { service: 'http_status:404' }] },
  })
  await api('POST', dns, {
    type: 'CNAME',
    proxied: true,
    name: host,
    content: tunnel.id + '.cfargotunnel.com',
  })
}
