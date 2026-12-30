// bun x tsx --test tests/media-delivery-postgres.mjs
// Always provision a disposable native stack. Never reuse an operator's origin, DB or bucket.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
// Two 16×16 VP8 frames encoded with FFmpeg. No codec dependency at test time.
const webm = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIG7TbuMU6uEElTDZ1OsggEI7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmlSrXsYMPQkBNgIRMYXZmV0GETGF2ZhZUrmvIrgEAAAAAAAA/14EBc8WIAAAAAAAAAAGcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QE95DV4JCwgRC6gRCagQJVsIRVuYEBElTDZ6xzc6ljwItjxYgAAAAAAAAAAWfImEWjh0VOQ09ERVJEh4tMYXZjIGxpYnZweB9DtnXZ54EAo72BAACA8AIAnQEqEAAQAABHCIWFiIWEiAICAnWqA/gD+gINTRgA/v1u8//jmTcwxP+Obf/xYTwOKMj/8VEAo5WBAFMAsQEABRCsABgAGFgv9AAIAAA=',
  'base64',
)

function form(bytes = png, type = 'image/png', name = 'cover.png') {
  const body = new FormData()
  body.set('file', new Blob([bytes], { type }), name)
  return body
}

function target({ id, version }) {
  return { 'x-daoco-media-request': id, 'x-daoco-media-version': String(version) }
}

test('native agent delivery commits one private file with its assigned Work and leaves Social to the editor', async (t) => {
  const project = 'brain-media-test-' + randomUUID()
  const compose = (...args) =>
    execFileSync('docker', ['compose', '-p', project, '-f', 'compose.yaml', ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, COMPOSE_DISABLE_ENV_FILE: '1', BRAIN_PORT: '0' },
      timeout: 240_000,
    }).trim()
  t.after(() => compose('down', '--volumes', '--rmi', 'local'))
  compose('up', '--build', '--wait', '--wait-timeout', '180')
  const address = compose('port', 'app', '3000')
  assert.match(address, /^127\.0\.0\.1:\d+$/)
  const origin = 'http://' + address
  const setupToken = compose('logs', '--no-color', 'app').match(/First owner setup token: (\S+)/)?.[1]
  assert.ok(setupToken)

  async function request(path, headers = {}, body, status = 200) {
    if (body && !(body instanceof FormData) && !(body instanceof ReadableStream)) {
      headers = { ...headers, 'content-type': 'application/json' }
      body = JSON.stringify(body)
    }
    const res = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body,
      duplex: 'half',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    })
    assert.equal(res.status, status, path + ' returned ' + res.status)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    return res
  }
  const json = async (...args) => (await request(...args)).json()
  const setup = await request(
    '/api/setup',
    {},
    {
      setupToken,
      email: 'owner@example.test',
      password: randomUUID(),
      name: 'Owner',
      brand: 'Studio',
    },
  )
  const owner = { cookie: setup.headers.getSetCookie()[0].split(';')[0] }
  const brandId = (await json('/api/me', owner)).brands[0].id
  const brand = '/api/brands/' + brandId
  const assets = brand + '/assets'
  const tool = (name, args = {}, auth = owner, status) =>
    json('/api/tools/' + name, auth, { brandId, ...args }, status)
  const connect = (name) => json('/api/agents', owner, { name, brandIds: [brandId] })
  const agent = await connect('Artist')
  const bearer = { authorization: 'Bearer ' + agent.token }
  const other = { authorization: 'Bearer ' + (await connect('Other')).token }
  const foreign = await tool('create_brand', { name: 'Outside' })
  const { code } = await json('/api/invites', owner, { brandId, role: 'viewer' })
  const joined = await request(
    '/api/join',
    {},
    {
      invite: code,
      name: 'Viewer',
      email: 'viewer@example.test',
      password: randomUUID(),
    },
  )
  const viewer = { cookie: joined.headers.getSetCookie()[0].split(';')[0] }
  await json(assets, viewer, form(), 403)
  const reference = await json(assets, owner, form(png, 'image/png', 'reference.png'))
  const brief = {
    kind: 'image',
    prompt: 'Illustrate the release.',
    format: 'square',
    referenceIds: [reference.id],
    assigneeId: agent.id,
  }
  await tool('request_media', brief, bearer, 403)
  const image = await tool('request_media', brief)
  const [task] = await tool('list_media_requests', {}, bearer)
  assert.equal(task.id, image.id)
  assert.deepEqual(await tool('list_media_requests', {}, other), [])
  assert.deepEqual(Buffer.from(await (await request(task.references[0].path, bearer)).arrayBuffer()), png)
  await request(task.references[0].path, {}, undefined, 401)

  const delivery = { ...bearer, ...target(task) }
  const ordinary = await tool('create_work', { title: 'Check spelling', assigneeId: agent.id })
  await json(assets, { ...bearer, ...target(ordinary) }, form(), 403)
  await json(assets, target(task), form(), 401)
  await json(assets, bearer, form(), 403)
  await json(assets, { ...owner, ...target(task) }, form(), 403)
  await json(assets, { ...other, ...target(task) }, form(), 403)
  await json('/api/brands/' + foreign.id + '/assets', delivery, form(), 403)
  await json(assets, { ...bearer, 'x-daoco-media-version': '1' }, form(), 400)
  await json(assets, { ...bearer, 'x-daoco-media-request': task.id }, form(), 400)
  for (const version of ['0', '01', '+1', '1e0', '1.0', '0x1', '1, 1', '9007199254740992'])
    await json(assets, { ...delivery, 'x-daoco-media-version': version }, form(), 400)
  await json(assets, { ...delivery, 'x-daoco-media-version': String(task.version + 1) }, form(), 409)
  const extra = form()
  extra.append('file', 'second value')
  await json(assets, delivery, extra, 400)
  await json(assets, delivery, form(webm, 'video/webm', 'wrong.webm'), 400)
  await json(assets, delivery, form('text', 'text/plain', 'wrong.txt'), 400)
  await json(assets, delivery, form('pretend PNG'), 400)

  // Hold the request open after the last file byte. Observe the private object
  // before advancing Work, so the second version check and cleanup are deterministic.
  const objects = () =>
    JSON.parse(
      compose(
        'exec',
        '-T',
        'app',
        'node',
        '--input-type=module',
        '-e',
        `
    import { S3Client, ListObjectsV2Command } from '@aws-sdk/client-s3'
    import { readFileSync } from 'node:fs'
    const s3 = new S3Client({
      endpoint: process.env.S3_ENDPOINT, region: 'us-east-1', forcePathStyle: true,
      credentials: { accessKeyId: readFileSync('/run/s3/access_key', 'utf8'), secretAccessKey: readFileSync('/run/s3/secret_key', 'utf8') },
    })
    const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket: process.env.S3_BUCKET }))
    console.log(JSON.stringify(Contents.map(item => item.Key).sort()))
  `,
      ),
    )
  assert.deepEqual(objects(), [reference.key])
  const encoded = new Response(form())
  const bytes = new Uint8Array(await encoded.arrayBuffer())
  let finish
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      finish = () => controller.close()
    },
  })
  const pending = json(
    assets,
    { ...delivery, 'content-type': encoded.headers.get('content-type') },
    body,
    409,
  )
  let claimed
  try {
    for (let i = 0; i < 20; i++) {
      await delay(100)
      if (objects().length === 2) break
    }
    assert.equal(objects().length, 2)
    assert.equal((await tool('list_assets')).length, 1)
    claimed = await tool('claim_work', { id: task.id, version: task.version }, bearer)
  } finally {
    finish()
    await pending
  }
  assert.deepEqual(objects(), [reference.key])
  const current = { ...bearer, ...target(claimed) }
  const largeImage = Buffer.alloc(26 * 1024 ** 2)
  png.copy(largeImage)
  const cover = await json(assets, current, form(largeImage))
  assert.ok(cover.id && !('key' in cover))
  assert.equal(cover.size, largeImage.length)
  await json(assets, current, form(), 403)
  const video = await tool('request_media', { ...brief, kind: 'video', referenceIds: [cover.id] })
  const videoHeaders = { ...bearer, ...target(video) }
  await json(assets, videoHeaders, form(), 400)
  await json(assets, videoHeaders, form(png, 'video/mp4', 'fake.mp4'), 400)
  const clip = await json(assets, videoHeaders, form(webm, 'video/webm', 'release.webm'))
  const { brand: state, contentUsage } = await json(brand, owner)
  assert.equal(contentUsage.limit, 25 * 1024 ** 3)
  assert.ok(contentUsage.used > state.assets.reduce((bytes, file) => bytes + file.size, 0))
  assert.deepEqual(state.reviews, [])
  assert.deepEqual(objects(), state.assets.map((a) => a.key).sort())
  assert.equal(state.assets.length, 3)
  for (const [work, asset, bytes] of [
    [image, cover, largeImage],
    [video, clip, webm],
  ]) {
    const completed = state.work.find((w) => w.id === work.id)
    assert.equal(completed.status, 'completed')
    assert.equal(completed.completedBy, agent.name)
    assert.equal(completed.media.assetId, asset.id)
    assert.deepEqual(Buffer.from(await (await request(asset.path, owner)).arrayBuffer()), bytes)
  }
  assert.deepEqual(await tool('list_media_requests', {}, bearer), [])
})
