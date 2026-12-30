import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { mediaPartSize, previewFileLimit, singleUploadLimit } from '../src/cloud/mediaRules'
import { receiveAsset } from '../src/server/transfers'

const { run } = await import(new URL('../scripts/brain.mjs', import.meta.url).href)
const env = { BRAIN_URL: 'https://brain.example.test', BRAIN_TOKEN: 'fixture-token' }
const assets = '/api/brands/brand/assets'
const upload = assets + '/uploads/upload'
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ncO8AAAAASUVORK5CYII=',
  'base64',
)
const clip = Buffer.alloc(singleUploadLimit + 7)
clip.write('000000146674797069736f6d000002006d7034320000000c6d6f6f7600000001000000006d646174', 'hex')
clip.fill(17, mediaPartSize, singleUploadLimit)
clip.fill(23, singleUploadLimit)

async function client(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'agent-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = (name: string) => join(dir, name)
  const calls: Request[] = []
  function send(args: string[], replies: Response[], overrides = {}) {
    return run(args, { ...env, ...overrides }, async (url: URL, init: RequestInit) => {
      const req = new Request(url, init)
      // Simulate a server consuming native multipart bodies before responding.
      if (init.body instanceof ReadableStream) {
        const body = await req.arrayBuffer()
        assert.equal(req.headers.get('content-length'), String(body.byteLength))
        calls.push(new Request(url, { ...init, body }))
      } else calls.push(req)
      const response = replies.shift()
      if (!response) throw Error('Lost response')
      return response
    })
  }
  const deliver = (name: string, ...replies: Response[]) =>
    send(['deliver-media', 'brand', 'work', '3', path(name)], replies)
  function routes() {
    return calls.map((r) => {
      const url = new URL(r.url)
      assert.equal(url.origin, env.BRAIN_URL)
      assert.equal(url.search, '')
      assert.equal(r.redirect, 'error')
      assert.equal(r.headers.get('authorization'), 'Bearer ' + env.BRAIN_TOKEN)
      assert.equal(r.headers.get('x-daoco-media-request'), 'work')
      assert.equal(r.headers.get('x-daoco-media-version'), '3')
      assert.equal(r.headers.has('cookie') || r.headers.has('origin'), false)
      return r.method + ' ' + url.pathname
    })
  }
  return { path, calls, send, deliver, routes }
}

test('media-reference saves only to a new private file, using the exact assignment and version', async (t) => {
  const { path, send, routes } = await client(t)
  const file = path('reference.png')
  const args = ['media-reference', 'brand', 'work', '3', 'ref', file]
  const headers = { 'content-type': 'image/png', 'content-length': String(png.length) }
  await send(args, [new Response(Uint8Array.from(png), { headers })])
  assert.deepEqual(routes(), ['GET ' + assets + '/ref'])
  assert.deepEqual(await readFile(file), png)
  assert.equal((await stat(file)).mode & 0o077, 0)
  await assert.rejects(send(args, [new Response('replacement', { headers })]), /EEXIST/)
  assert.deepEqual(await readFile(file), png)
  const partial = path('incomplete.png')
  await assert.rejects(send([...args.slice(0, -1), partial], [new Response('short', { headers })]))
  await assert.rejects(stat(partial), /ENOENT/)
})

test('JPEG, WebP and WebM uploads identify the file type and reject mismatched bytes locally', async (t) => {
  const { path, calls, deliver } = await client(t)
  for (const [name, type, hex] of [
    ['product.jpg', 'image/jpeg', 'ffd8ffe000104a46494600010100000100010000ffd9'],
    ['cover.webp', 'image/webp', '5249464612000000574542505650385806000000000000000000'],
    ['short.webm', 'video/webm', '1a45dfa3874282847765626d18538067820102'],
  ]) {
    await writeFile(path(name), Buffer.from(hex, 'hex'))
    await deliver(name, Response.json({ id: 'done' }))
    const file = (await calls.at(-1)!.formData()).get('file') as File
    assert.equal(file.type, type)
    await writeFile(path(name), png)
    await assert.rejects(deliver(name), /header/)
  }
  assert.equal(calls.length, 3)
})

test('deliver-media sends one file at the cutoff and for larger native uploads', async (t) => {
  const { path, deliver, routes, calls } = await client(t)
  const bytes = Buffer.alloc(singleUploadLimit)
  png.copy(bytes)
  await writeFile(path('Finished image.PNG'), bytes)
  const asset = () => Response.json({ id: 'done', key: 'private', token: env.BRAIN_TOKEN })
  assert.deepEqual(JSON.parse(await deliver('Finished image.PNG', asset())), {
    id: 'done',
    name: 'Finished image.PNG',
    type: 'image/png',
    size: bytes.length,
  })
  await writeFile(path('movie.mp4'), clip)
  await deliver('movie.mp4', Response.json({ setup: false }), asset())
  assert.deepEqual(routes(), ['POST ' + assets, 'GET /api/status', 'POST ' + assets])
  for (const [index, name, type, data] of [
    [0, 'Finished image.PNG', 'image/png', bytes],
    [2, 'movie.mp4', 'video/mp4', clip],
  ] as const) {
    const form = await calls[index].formData()
    assert.deepEqual([...form.keys()], ['file'])
    const file = form.get('file') as File
    assert.equal(file.name, name)
    assert.equal(file.type, type)
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), data)
  }
})

const begin = () => [Response.json({ candidate: true }), Response.json({ uploadId: 'upload' })]
const parts = () => [
  Response.json({ received: mediaPartSize }),
  Response.json({ received: singleUploadLimit }),
]
const failure = (status: number) => Response.json({ error: env.BRAIN_TOKEN }, { status })
const start = ['GET /api/status', 'POST ' + assets + '/uploads']

test('Convex receives exact ordered parts and retries the identical final bytes once on 5xx', async (t) => {
  const { path, deliver, routes, calls } = await client(t)
  await writeFile(path('movie.mp4'), clip)
  const result = await deliver(
    'movie.mp4',
    ...begin(),
    ...parts(),
    failure(502),
    Response.json({ id: 'done' }),
  )
  assert.equal(JSON.parse(result).id, 'done')
  assert.deepEqual(routes(), [...start, ...[0, 1, 2, 2].map((index) => 'POST ' + upload + '/' + index)])
  assert.equal(calls[1].headers.get('content-type'), 'application/json')
  assert.deepEqual(await calls[1].json(), { name: 'movie.mp4', type: 'video/mp4', size: clip.length })
  for (const [index, part] of calls.slice(2).entries()) {
    const offset = Math.min(index, 2) * mediaPartSize
    assert.equal(part.headers.get('content-type'), 'application/octet-stream')
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), clip.subarray(offset, offset + mediaPartSize))
  }
})

test('a stale part stops immediately, cancels the reservation and hides the response body', async (t) => {
  const { path, deliver, routes } = await client(t)
  await writeFile(path('movie.mp4'), clip)
  await assert.rejects(
    deliver('movie.mp4', ...begin(), ...parts(), failure(409), failure(403)),
    (error: Error) => {
      assert.match(error.message, /409.*list_media_requests/)
      assert.ok(!error.message.includes(env.BRAIN_TOKEN))
      return true
    },
  )
  assert.deepEqual(routes(), [
    ...start,
    ...[0, 1, 2].map((i) => 'POST ' + upload + '/' + i),
    'DELETE ' + upload,
  ])
})

test('an upload ID cannot change the upload route or trigger an arbitrary DELETE', async (t) => {
  const { path, routes, deliver } = await client(t)
  await writeFile(path('movie.mp4'), clip)
  await assert.rejects(
    deliver('movie.mp4', Response.json({ candidate: true }), Response.json({ uploadId: '..' })),
    /Invalid media ID/,
  )
  assert.deepEqual(routes(), start)
})

test('a lost final response can be recovered from cancellation without creating another upload', async (t) => {
  const { path, deliver, routes } = await client(t)
  await writeFile(path('movie.mp4'), clip)
  const settled = Response.json({ asset: { id: 'existing' } })
  const result = await deliver('movie.mp4', ...begin(), ...parts(), failure(503), failure(503), settled)
  assert.equal(JSON.parse(result).id, 'existing')
  assert.deepEqual(routes(), [
    ...start,
    ...[0, 1, 2, 2].map((i) => 'POST ' + upload + '/' + i),
    'DELETE ' + upload,
  ])
})

test('invalid credentials, IDs, versions and local files fail before sending bytes', async (t) => {
  const { path, calls, deliver, send } = await client(t)
  const file = path('image.png')
  await writeFile(file, png)
  const args = ['deliver-media', 'brand', 'work', '3', file]
  for (const overrides of [
    { BRAIN_TOKEN: '' },
    { BRAIN_URL: 'https://user:secret@example.test' },
    { BRAIN_URL: 'http://example.test' },
  ])
    await assert.rejects(send(args, [], overrides))
  for (const version of ['0', '-1', '01', '1.1', '1e2', '9007199254740992', '1\r\nInjected: header'])
    await assert.rejects(send(['deliver-media', 'brand', 'work', version, file], []))
  await assert.rejects(send(['deliver-media', '..', 'work', '3', file], []))
  await assert.rejects(send(['media-reference', 'brand', 'work', '3', '//elsewhere.test', file], []))
  await symlink(file, path('link.jpg'))
  await assert.rejects(deliver('link.jpg'))
  await assert.rejects(deliver('draft.svg'), /PNG/)
  await truncate(file, 0)
  await assert.rejects(deliver('image.png'), /nonempty/)
  await truncate(file, previewFileLimit + 1)
  await assert.rejects(deliver('image.png'), /1 GiB/)
  assert.equal(calls.length, 0)
})

test('the CLI streams a large native agent delivery without buffering the complete file', async (t) => {
  const { path } = await client(t)
  const source = path('cover.png')
  const size = 250 * 1024 ** 2 + 1
  await writeFile(source, png)
  await truncate(source, size)
  const result = await run(
    ['deliver-media', 'brand', 'work', '3', source],
    env,
    async (url: URL, init: RequestInit) => {
      if (url.pathname === '/api/status') return Response.json({ setup: false })
      assert.ok(init.body instanceof ReadableStream)
      const asset = await receiveAsset(
        new Request(url, init),
        size,
        'No space',
        async (stream) => {
          let received = 0
          await stream.pipeTo(
            new WritableStream({
              write(bytes) {
                assert.ok(bytes.byteLength <= mediaPartSize)
                received += bytes.byteLength
              },
            }),
          )
          return received
        },
        'image',
      )
      assert.equal(asset.size, size)
      return Response.json({ id: 'saved' })
    },
  )
  assert.equal(JSON.parse(result).size, size)
})

test('a changed file cancels its active reservation instead of mixing two renders', async (t) => {
  const { path } = await client(t)
  const source = path('cover.png')
  await writeFile(source, png)
  await truncate(source, previewFileLimit)
  let canceled = false
  await assert.rejects(
    run(['deliver-media', 'brand', 'work', '3', source], env, async (url: URL, init: RequestInit) => {
      if (url.pathname === '/api/status') return Response.json({ candidate: true })
      if (url.pathname === assets + '/uploads') {
        assert.equal(JSON.parse(String(init.body)).size, previewFileLimit)
        return Response.json({ uploadId: 'upload' })
      }
      if (url.pathname === upload + '/0') {
        await truncate(source, mediaPartSize)
        return Response.json({ received: mediaPartSize })
      }
      canceled = init.method === 'DELETE' && url.pathname === upload
      return Response.json({ ok: true })
    }),
    /File changed/,
  )
  assert.equal(canceled, true)
})
