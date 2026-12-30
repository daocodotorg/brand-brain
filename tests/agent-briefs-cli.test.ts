import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { promisify } from 'node:util'

const { run } = await import(new URL('../scripts/brain.mjs', import.meta.url).href)
const env = { BRAIN_URL: 'https://brain.example.test', BRAIN_TOKEN: 'fixture-token' }
const job = {
  id: 'task',
  version: 5,
  title: 'Draft',
  status: 'open',
  prompt: 'A private prompt $(exit 1)',
  feedback: 'Shorter please',
  output: 'First draft',
}
const context = { facts: ['From the Book'] }
const receipt = { id: job.id, version: 7, status: 'open', generation: 4, reviewId: 'review' }
function claim(minutes = 30) {
  return {
    id: job.id,
    version: 6,
    status: 'claimed',
    generation: 3,
    expiresAt: new Date(Date.now() + minutes * 60000).toISOString(),
  }
}
const scope = { brandId: 'brand' }
const ref = { ...scope, id: job.id, version: 6, generation: 3 }
const prefix = ['watch-briefs', scope.brandId, '--once', '--']
const worker = [process.execPath, '-e', 'console.log("draft")']

function client(...replies: unknown[]) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const request = async (url: URL, init: RequestInit) => {
    const req = new Request(url, init)
    calls.push({ name: url.pathname, args: await req.json() })
    assert.equal(url.origin, env.BRAIN_URL)
    assert.equal(req.method, 'POST')
    assert.equal(req.headers.get('authorization'), 'Bearer ' + env.BRAIN_TOKEN)
    assert.equal(req.headers.has('cookie'), false)
    assert.equal(req.redirect, 'error')
    const response = replies.shift()
    if (response === undefined) throw Error(env.BRAIN_TOKEN)
    return response instanceof Response ? response : Response.json(response)
  }
  const send = (args = worker) => run([...prefix, ...args], env, request)
  return { send, calls, request }
}

test('the Bun command passes the listed revision and current context only on stdin and submits one review', async (t) => {
  const calls: { name?: string; auth?: string; body: Record<string, unknown> }[] = []
  const replies = [
    [claim(), job, { ...job, id: 'later' }],
    claim(),
    context,
    { ...receipt, output: 'private' },
  ]
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    calls.push({ name: req.url, auth: req.headers.authorization, body: JSON.parse(data) })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(replies.shift()))
  })
  server.listen(0, '127.0.0.1')
  t.after(() => {
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const program = `
    const data = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
    const assert = require('node:assert/strict')
    assert.deepEqual(Object.keys(data).sort(), ['brandId', 'brief', 'context'])
    assert.equal(data.brandId, 'brand')
    assert.deepEqual(process.argv.slice(1), ['literal $HOME'])
    assert(!Object.keys(process.env).some(key => key.startsWith('BRAIN_')))
    console.error('private diagnostics')
    console.log([data.brief.prompt, data.brief.feedback, data.brief.output, data.context.facts[0]].join(' / '))
  `
  const { stdout, stderr } = await promisify(execFile)(
    'bun',
    ['run', '--silent', 'brain', ...prefix, process.execPath, '-e', program, 'literal $HOME'],
    {
      timeout: 10000,
      env: {
        PATH: process.env.PATH,
        BRAIN_URL: 'http://127.0.0.1:' + address.port,
        BRAIN_TOKEN: env.BRAIN_TOKEN,
        BRAIN_PASSWORD: 'password',
        BRAIN_SETUP_TOKEN: 'setup',
      },
    },
  )
  assert.equal(stderr, '')
  assert.deepEqual(JSON.parse(stdout), { id: job.id, version: 7, status: 'submitted', reviewId: 'review' })
  assert.deepEqual(
    calls.map((c) => c.name),
    ['list_briefs', 'claim_brief', 'get_brief', 'update_brief'].map((name) => '/api/tools/' + name),
  )
  for (const c of calls) assert.equal(c.auth, 'Bearer ' + env.BRAIN_TOKEN)
  const claimId = calls[1].body.requestId
  const updateId = calls[3].body.requestId
  assert.ok(claimId && updateId && claimId !== updateId)
  assert.deepEqual(
    calls.map((c) => c.body),
    [
      scope,
      { ...scope, id: job.id, version: job.version, requestId: claimId },
      { ...scope, task: job.prompt },
      {
        ...ref,
        action: 'request_review',
        requestId: updateId,
        output: [job.prompt, job.feedback, job.output, context.facts[0]].join(' / '),
      },
    ],
  )
})

test('a skipped module review finishes once without a review ID or an approval claim', async () => {
  const completed = { id: job.id, version: 7, status: 'completed', reviewSkipped: true }
  const { send, calls } = client([job], claim(), context, { ...completed, generation: 4, output: 'private' })
  assert.deepEqual(JSON.parse(await send()), completed)
  assert.equal(calls.length, 4)
  assert.equal(calls[3].args.action, 'request_review')
  for (const invalid of [
    { ...completed, reviewId: 'review' },
    { ...completed, status: 'open' },
  ]) {
    const attempt = client([job], claim(), context, invalid)
    await assert.rejects(attempt.send(), /Unconfirmed delivery/)
    assert.equal(attempt.calls.length, 4)
  }
})

test('an empty queue or an ongoing claim never starts another worker', async () => {
  for (const jobs of [[], [claim()]]) {
    const { send, calls } = client(jobs)
    assert.deepEqual(JSON.parse(await send(['missing-worker'])), { status: 'idle' })
    assert.deepEqual(calls, [{ name: '/api/tools/list_briefs', args: scope }])
  }
})

const failure = (status: number) => Response.json({ error: env.BRAIN_TOKEN }, { status })

test('a lost claim race stops before reading context or invoking the worker', async () => {
  const { send, calls } = client([job], failure(409))
  await assert.rejects(send(), /claim_brief.*409/)
  assert.equal(calls.length, 2)
})

test('delivery retries reuse the original request and output, never release on stale or uncertain delivery', async () => {
  for (const error of [undefined, failure(503)]) {
    const { send, calls } = client([job], claim(), context, error, receipt)
    assert.equal(JSON.parse(await send()).status, 'submitted')
    assert.equal(calls.length, 5)
    assert.deepEqual(calls[3], calls[4])
    assert.equal(calls[3].args.action, 'request_review')
  }
  for (const status of [409, 503]) {
    const { send, calls } = client([job], claim(), context, failure(status), failure(status))
    await assert.rejects(send(), (error: Error) => {
      assert.match(error.message, /update_brief failed/)
      assert.ok(!error.message.includes(env.BRAIN_TOKEN))
      return true
    })
    assert.equal(calls.length, status === 409 ? 4 : 5)
    for (const c of calls.slice(3)) assert.equal(c.args.action, 'request_review')
  }
})

test('failed preparation releases only the original claim and never starts a worker', async () => {
  for (const [reservation, data] of [
    [claim(1), context],
    [claim(), failure(500)],
  ]) {
    const { send, calls } = client([job], reservation, data, receipt)
    await assert.rejects(send(['missing-worker']), /expiring|get_brief failed/)
    assert.equal(calls.length, 4)
    assert.deepEqual(calls[3], {
      name: '/api/tools/update_brief',
      args: { ...ref, action: 'release', requestId: calls[3].args.requestId },
    })
  }
})

test('worker failures and invalid text never reach Reviews or trigger immediate re-execution', async () => {
  for (const program of [
    ['missing-worker'],
    [process.execPath, '-e', 'console.log("private"); process.exit(1)'],
    [process.execPath, '-e', 'console.log("   ")'],
    [process.execPath, '-e', 'console.log("x".repeat(20001))'],
    [process.execPath, '-e', 'console.log("x".repeat(1000000))'],
    [process.execPath, '-e', 'process.stdout.write(Buffer.from([255]))'],
  ]) {
    const { send, calls } = client([job], claim(), context)
    await assert.rejects(send(program), /Brief worker failed/)
    assert.equal(calls.length, 3)
  }
})

test('reject invalid commands and remote HTTP before listing briefs', async () => {
  const { request, calls } = client()
  for (const args of [
    prefix,
    ['watch-briefs', 'brand', 'node'],
    ['watch-briefs', 'brand', '--unexpected', '--', 'node'],
  ])
    await assert.rejects(run(args, env, request))
  for (const override of [{ BRAIN_URL: 'http://remote.example.test' }, { BRAIN_TOKEN: '' }])
    await assert.rejects(run([...prefix, ...worker], { ...env, ...override }, request))
  assert.equal(calls.length, 0)
})

const slowWorker = [process.execPath, '-e', 'setTimeout(() => console.log("too late"), 5000)']

test('worker runtime leaves room for delivery before the claim expires', async () => {
  const { send, calls } = client(
    [job],
    { ...claim(), expiresAt: new Date(Date.now() + 90_300).toISOString() },
    context,
  )
  await assert.rejects(send(slowWorker), /timed out/)
  assert.equal(calls.length, 3)
})

test('stopping a running watcher releases the current claim and removes signal handlers', async () => {
  const listeners = process.listenerCount('SIGTERM')
  const { request, calls } = client([job], claim(), context, receipt)
  const watching = run(['watch-briefs', 'brand', '--', ...slowWorker], env, request)
  setImmediate(() => process.emit('SIGTERM'))
  assert.deepEqual(JSON.parse(await watching), { status: 'stopped' })
  assert.equal(process.listenerCount('SIGTERM'), listeners)
  assert.equal(calls.length, 4)
  assert.equal(calls[3].args.action, 'release')
})
