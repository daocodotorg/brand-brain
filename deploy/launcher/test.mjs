import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { listen } from './server.mjs'

async function fixture(t, ttl) {
  const home = mkdtempSync(join(tmpdir(), 'brain-launch-test-'))
  const calls = []
  const run = (command, args, options) => {
    const input = options.stdio[0]
    calls.push({ command, args, options, input: input === 'ignore' ? null : readFileSync(input, 'utf8') })
    return new EventEmitter()
  }
  const { url, close } = await listen({ run, home, ttl })
  t.after(() => {
    close()
    rmSync(home, { recursive: true, force: true })
  })
  const post = (fields, headers = {}) =>
    fetch(url, {
      method: 'POST',
      headers: { Origin: new URL(url).origin, ...headers },
      body: new URLSearchParams(fields),
    })
  return { url, calls, home, post }
}

const paid = { provider: 'railway', region: 'ams', workspace: 'test-workspace' }

test('private loopback page rejects wrong path, host, origin and unexpected inputs', async (t) => {
  const { url, post, calls } = await fixture(t)
  const page = await fetch(url)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}$/)
  assert.match(await page.text(), /Create paid Railway project/)
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.equal((await fetch(new URL('/', url))).status, 403)
  const wrongHost = await new Promise((resolve, reject) => {
    const req = request(url, { headers: { Host: 'localhost' } }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(wrongHost, 403)
  assert.equal((await post(paid, { Origin: 'https://example.org' })).status, 403)
  assert.equal((await fetch(url, { method: 'POST', body: new URLSearchParams(paid) })).status, 403)
  assert.equal((await post(paid, { 'Content-Type': 'text/plain' })).status, 403)
  assert.equal((await post({ ...paid, region: 'localhost' })).status, 400)
  assert.equal((await post({ ...paid, workspace: '--help' })).status, 400)
  assert.equal((await post({ ...paid, path: '/tmp' })).status, 400)
  assert.equal((await post({ provider: 'docker', host: 'bad host' })).status, 400)
  assert.equal((await post({ provider: 'docker', host: 'a'.repeat(1500) })).status, 413)
  assert.equal(calls.length, 0)
})

test('a double submission starts at most one project, then retires the URL', async (t) => {
  const { calls, url, post } = await fixture(t)
  const results = await Promise.allSettled([post(paid), post(paid)])
  assert.equal(results.filter((r) => r.value?.status === 202).length, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, process.execPath)
  assert.deepEqual(calls[0].args, ['deploy/railway/launch.mjs', '--launch', 'test-workspace', 'ams'])
  assert.equal(calls[0].input, null)
  await assert.rejects(fetch(url))
})

test('Cloudflare requires a private regular file, passed only on stdin', async (t) => {
  const { home, calls, post } = await fixture(t)
  const fields = {
    provider: 'cloudflare',
    host: 'brain.example.org',
    account: 'a'.repeat(32),
    zone: 'b'.repeat(32),
  }
  const file = join(home, 'cloudflare-api-token')
  assert.equal((await post(fields)).status, 400)
  symlinkSync(import.meta.filename, file)
  assert.equal((await post(fields)).status, 400)
  unlinkSync(file)
  writeFileSync(file, 'mock-token')
  chmodSync(file, 0o644)
  assert.equal((await post(fields)).status, 400)
  assert.equal(calls.length, 0)
  chmodSync(file, 0o600)
  const result = await post(fields)
  assert.equal(result.status, 202)
  assert.doesNotMatch(await result.text(), /mock-token/)
  assert.equal(calls[0].input, 'mock-token')
  assert.deepEqual(calls[0].args, [
    'deploy/cloudflare/launch.mjs',
    '--launch',
    fields.host,
    fields.account,
    fields.zone,
  ])
})

test('Docker uses the bundled compose files and a hostname in the environment', async (t) => {
  const { calls, post } = await fixture(t)
  assert.equal((await post({ provider: 'docker', host: 'brain.example.org' })).status, 202)
  assert.equal(calls[0].command, 'docker')
  assert.deepEqual(calls[0].args, [
    'compose',
    '-f',
    'compose.yaml',
    '-f',
    'deploy/vps/https.yaml',
    'up',
    '--build',
    '-d',
    '--wait',
  ])
  assert.equal(calls[0].options.env.BRAIN_DOMAIN, 'brain.example.org')
})

test('unused setup link expires without starting a job', async (t) => {
  const { url, calls } = await fixture(t, 20)
  await delay(60)
  await assert.rejects(fetch(url))
  assert.equal(calls.length, 0)
})
