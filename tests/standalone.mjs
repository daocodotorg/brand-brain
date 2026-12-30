// Invoked inside the Linux app container by scripts/verify-standalone.sh.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'

function routes(path) {
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split(/\s+/))
}

function verifyNetwork() {
  const v4 = routes('/proc/net/route').slice(1)
  assert.ok(v4.length > 0, 'Expected an internal IPv4 route')
  assert.ok(!v4.some((row) => row[1] === '00000000' && row[7] === '00000000'), 'IPv4 default route found')
  if (existsSync('/proc/net/ipv6_route')) {
    // Linux also lists unreachable default routes. RTF_REJECT (0x200) cannot forward packets.
    const v6 = routes('/proc/net/ipv6_route')
    assert.ok(
      !v6.some((row) => /^0+$/.test(row[0]) && row[1] === '00' && !(parseInt(row[8], 16) & 0x200)),
      'IPv6 default route found',
    )
  }
  console.log('Only internal Docker networks. No IPv4 or IPv6 default route in app.')
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function snapshot() {
  let password = ''
  for await (const chunk of process.stdin) password += chunk
  assert.ok(password, 'Missing test password')

  async function request(path, options) {
    const response = await fetch('http://127.0.0.1:3000' + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      ...options,
    })
    assert.ok(response.ok, `${path} returned HTTP ${response.status}`)
    return response
  }

  const auth = await request('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.test', password }),
  })
  const cookie = auth.headers.getSetCookie()[0]?.split(';')[0]
  assert.ok(cookie, 'Missing login cookie')
  await auth.body?.cancel()
  const get = (path) => request(path, { headers: { cookie } })
  const account = await (await get('/api/me')).json()
  assert.deepEqual(
    account.brands.map((b) => b.name),
    ['Juniper Press', 'Cedar Books', 'Juniper Press'],
  )
  const records = []
  for (const { id, role } of account.brands) {
    assert.equal(role, 'owner')
    const path = '/api/brands/' + id
    const { brand } = await (await get(path)).json()
    assert.equal(brand.id, id)
    const files = []
    for (const asset of brand.assets) {
      const response = await get(path + '/assets/' + asset.id)
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.equal(bytes.byteLength, asset.size)
      assert.equal(bytes.toString(), 'Juniper rate card — spring edition.\n')
      files.push(sha256(bytes))
    }
    records.push({ brand, files })
  }
  const [original, other, imported] = records.map((r) => r.brand)
  assert.equal(original.entries[0].body, 'Juniper costs $59 per month.')
  assert.equal(original.reviews[0].status, 'approved')
  assert.equal(imported.reviews[0].status, 'archived')
  assert.deepEqual(imported.agents, [])
  assert.deepEqual(other.entries, [])
  assert.deepEqual(
    records.map((r) => r.files.length),
    [1, 0, 1],
  )

  // Cover all brand data, access roles, work and history plus the bytes returned by the storage API.
  console.log(sha256(JSON.stringify({ account, records })))
}

if (process.argv.at(-1) === 'network') verifyNetwork()
else if (process.argv.at(-1) === 'snapshot') await snapshot()
else throw new Error('Run scripts/verify-standalone.sh')
