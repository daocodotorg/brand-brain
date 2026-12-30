import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { internal } from '../convex/_generated/api'
import { fixture } from './cloudFixture'
import { digest, establish, gateway } from '../src/cloud/auth'
import { empty } from '../src/domain/empty'
import {
  maxMediaParts,
  mediaPartBudget,
  mediaPartSize,
  previewBrandLimit,
  previewFileLimit,
  singleUploadLimit,
} from '../src/cloud/mediaRules'
import { GiB, includedStorage, maxAssetBytes, maxStorageGiB, MiB } from '../src/domain/storage'
import { uploadPostMedia } from '../src/web/uploadPostMedia'

const origin = 'https://candidate.example.test'
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ncO8AAAAASUVORK5CYII=',
  'base64',
)
const mp4 = Buffer.from(
  '000000146674797069736f6d000002006d7034320000000c6d6f6f76000000010000000c6d64617401020304',
  'hex',
)
function upload(bytes: Uint8Array = png, type = 'image/png') {
  const form = new FormData()
  form.set('file', new File([Uint8Array.from(bytes)], 'Café.' + type.split('/')[1], { type }))
  return form
}

async function setup(t: TestContext, used = 0) {
  const f = fixture(origin)
  t.after(f.restore)
  const brand = empty('Coffee')
  const other = empty('Other')
  if (used) brand.assets.push({ id: 'prior', name: 'Prior.png', size: used, type: 'image/png', key: 'prior' })
  const { person, membership } = await f.t.run(async ({ db }) => {
    const person = await db.insert('people', { name: 'Member' })
    for (const b of [brand, other]) {
      await db.insert('brands', { key: b.id, name: b.name, createdAt: b.createdAt })
      await db.insert('brandParts', { brand: b.id, part: 0, json: JSON.stringify(b) })
    }
    await db.insert('memberships', { person, brand: other.id, role: 'owner' })
    const membership = await db.insert('memberships', { person, brand: brand.id, role: 'owner' })
    return { person, membership }
  })
  const cookie = (await establish(person)).split(';')[0]
  const brandId = brand.id
  const base = '/api/brands/' + brand.id + '/assets'
  const request = async (path: string, body?: BodyInit, extra = {}, method = body ? 'POST' : 'GET') => {
    const r = await f.app.request(origin + path, { method, body, headers: { cookie, origin, ...extra } })
    assert.match(r.headers.get('cache-control') ?? '', /no-store/)
    return r
  }
  const role = (role: 'owner' | 'editor' | 'viewer') => f.t.run(({ db }) => db.patch(membership, { role }))
  const tool = (name: string, params: object) => {
    const args = { brandId, requestId: crypto.randomUUID(), ...params }
    return gateway('tool', { person, brandId, name, args, hash: digest(JSON.stringify([name, args])) })
  }
  const view = async () => (await gateway('view', { person, brandId })).brand
  const usage = async () => (await gateway('view', { person, brandId })).contentUsage
  // Keep the large prior asset's size at the same digit count. No blob is
  // needed to model a brand with just a few bytes of combined space left.
  async function leaveFree(bytes: number) {
    const { limit, used } = await usage()
    await f.t.run(async ({ db }) => {
      const row = await db
        .query('brandParts')
        .withIndex('part', (q) => q.eq('brand', brandId))
        .unique()
      const book = JSON.parse(row!.json)
      book.assets.find((file: { id: string }) => file.id === 'prior').size += limit - used - bytes
      await db.patch(row!._id, { json: JSON.stringify(book) })
    })
    assert.equal((await usage()).used, limit - bytes)
  }
  const stored = () => f.t.run(({ db }) => db.query('assetBlobs').collect())
  const begin = (info = {}, headers = {}) =>
    request(
      base + '/uploads',
      JSON.stringify({ name: 'Clip.mp4', type: 'video/mp4', size: 5 * MiB, ...info }),
      { 'content-type': 'application/json', ...headers },
    )
  const part = (id: string, index: number, bytes: Uint8Array, headers = {}, brand = base) =>
    request(brand + '/uploads/' + id + '/' + index, Uint8Array.from(bytes), {
      'content-type': 'application/octet-stream',
      ...headers,
    })
  const cancel = (id: string, headers = {}) => request(base + '/uploads/' + id, undefined, headers, 'DELETE')
  const unfinished = () => f.t.run(({ db }) => db.query('mediaUploads').collect())
  const blobs = () => f.t.run(({ db }) => db.system.query('_storage').collect())
  return {
    begin,
    part,
    cancel,
    unfinished,
    blobs,
    cookie,
    membership,
    f,
    base,
    person,
    brandId,
    request,
    role,
    tool,
    view,
    usage,
    leaveFree,
    stored,
    other: '/api/brands/' + other.id + '/assets',
  }
}

// A trailing movie box that can straddle a part boundary, as on phone videos.
function movie(size: number) {
  const bytes = Buffer.alloc(size, 0x7b)
  mp4.copy(bytes, 0, 0, 20)
  bytes.writeUInt32BE(size - 32, 20)
  bytes.write('mdat', 24)
  for (let i = mediaPartSize; i < size - 12; i += mediaPartSize) bytes.writeUInt32BE(i, i - 2)
  mp4.copy(bytes, size - 12, 20, 32)
  return bytes
}

async function editor(t: TestContext) {
  const fixture = await setup(t)
  const { f, cookie, brandId } = fixture
  const gatewayFetch = globalThis.fetch
  const requests: number[] = []
  globalThis.fetch = (input, init) => {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return gatewayFetch(input, init)
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    headers.set('origin', origin)
    if (init?.body instanceof Blob) requests.push(init.body.size)
    return Promise.resolve(f.app.request(origin + input, { ...init, headers }))
  }
  return { ...fixture, requests }
}

test('the standard editor keeps one multipart request for a video over the single-request limit', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  const file = new File([new Uint8Array(singleUploadLimit + 1)], 'long.webm', { type: 'video/webm' })
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/brands/local/assets')
    assert.ok(init?.body instanceof FormData)
    assert.equal((init.body.get('file') as File).size, file.size)
    return Response.json({ id: 'saved' })
  }
  const result = await uploadPostMedia('local', file, false, () => assert.fail('Unexpected chunk'))
  assert.equal(result.id, 'saved')
})

test('the per-minute part budget covers a full upload and retries, separate from upload creation', async (t) => {
  const { f, person, begin, part } = await editor(t)
  assert.ok(mediaPartBudget > maxMediaParts)
  for (let i = 0; i < 60; i++) assert.equal((await begin({ size: -1 })).status, 400)
  assert.equal((await begin()).status, 429)
  await f.t.run(({ db }) =>
    db.insert('tickets', {
      key: 'rate:media-person:' + digest(person),
      value: mediaPartBudget - 1,
      expires: Date.now() + 60_000,
    }),
  )
  assert.equal((await part('missing', 0, Uint8Array.of(0), library)).status, 404)
  assert.equal((await part('missing', 0, Uint8Array.of(0), library)).status, 429)
})

const library = { 'x-daoco-library': '1' }

test('Files can commit the full 1 GiB, seek across the final parts', async (t) => {
  const { f, base, begin, part, request, unfinished, usage, tool } = await setup(t)
  assert.equal(previewFileLimit, maxAssetBytes)
  assert.equal(previewBrandLimit, includedStorage)
  assert.ok(previewFileLimit >= 250 * MiB && previewBrandLimit >= 2 * 1024 * MiB)
  const file = { name: 'Film.webm', type: 'video/webm', size: previewFileLimit }
  const before = await usage()
  const { uploadId } = await (await begin(file, library)).json()
  assert.deepEqual(await usage(), { ...before, reserved: file.size })
  const first = Buffer.alloc(mediaPartSize, 1)
  Buffer.from('1a45dfa3874282847765626d18538067820102', 'hex').copy(first)
  assert.equal((await part(uploadId, 0, first, library)).status, 200)
  const [row] = await unfinished()
  // Represent identical intervening parts with a shared fixture blob. Exercise
  // the actual final requests and range reads without allocating a GiB in CI.
  await f.t.run(({ db }) => db.patch(row._id, { parts: Array(maxMediaParts - 2).fill(row.parts[0]) }))
  assert.equal((await part(uploadId, maxMediaParts, first, library)).status, 400)
  assert.equal((await part(uploadId, maxMediaParts - 2, first, library)).status, 200)
  const last = Buffer.alloc(mediaPartSize, 2)
  const final = await part(uploadId, maxMediaParts - 1, last, library)
  assert.equal(final.status, 200)
  const asset = await final.json()
  assert.equal(asset.size, file.size)
  const saved = await usage()
  assert.equal(saved.reserved, 0)
  assert.equal(saved.used, saved.documentBytes + file.size)
  const start = file.size - mediaPartSize - 2
  const range = { range: 'bytes=' + start + '-' + (start + 3) }
  const path = base + '/' + asset.id
  assert.equal((await request(path, undefined, { ...range, cookie: '' })).status, 401)
  const seek = await request(path, undefined, range)
  assert.equal(seek.status, 206)
  assert.deepEqual([...new Uint8Array(await seek.arrayBuffer())], [1, 1, 2, 2])
})

test('canceling an in-flight Files upload releases the reservation and private parts', async (t) => {
  const { brandId, requests, usage, unfinished, blobs } = await editor(t)
  const initial = await usage()
  const controller = new AbortController()
  const file = new File([movie(5 * MiB)], 'clip.mp4', { type: 'video/mp4' })
  await assert.rejects(
    uploadPostMedia(brandId, file, true, () => controller.abort(), true, controller.signal),
    { name: 'AbortError' },
  )
  assert.deepEqual(requests, [mediaPartSize])
  assert.deepEqual(await unfinished(), [])
  assert.deepEqual(await blobs(), [])
  assert.deepEqual(await usage(), initial)
})

async function artist(t: TestContext) {
  const fixture = await setup(t)
  const { brandId, request, tool } = fixture
  async function issue(media = true) {
    const r = await request('/api/agents', JSON.stringify({ name: 'Creator', media, brandIds: [brandId] }), {
      'content-type': 'application/json',
    })
    assert.equal(r.status, 200)
    return r.json()
  }
  const agent = await issue()
  const assign = async (kind: string, referenceIds: string[] = []) => {
    const task = await tool('request_media', {
      kind,
      format: 'square',
      prompt: 'Coffee and a book',
      referenceIds,
      assigneeId: agent.id,
    })
    const headers = {
      authorization: 'Bearer ' + agent.token,
      'x-daoco-media-request': task.id,
      'x-daoco-media-version': String(task.version),
    }
    return { task, headers }
  }
  return { ...fixture, assign, issue, agent }
}

test('Brand Files work independently and delivery is bound to one agent, reference and task', async (t) => {
  const { assign, issue, view, stored, request, base, other, role, agent, brandId, tool } = await artist(t)
  await role('viewer')
  assert.equal((await request(base, upload(), library)).status, 403)
  await role('editor')
  const ref = await (await request(base, upload(), library)).json()
  assert.ok(ref.id)
  const privateFile = await (await request(base, upload(), library)).json()
  await role('owner')
  const { headers, task } = await assign('image', [ref.id])
  const wrong = await issue()
  const plain = await issue(false)
  const from = (token: string) => ({ ...headers, authorization: 'Bearer ' + token })
  assert.equal((await request(base, upload(), from(plain.token))).status, 403)
  assert.equal((await request(base, upload(), from(wrong.token))).status, 403)
  assert.equal((await request(other, upload(), headers)).status, 403)
  assert.equal((await request(base, upload(), { ...headers, 'x-daoco-media-version': '2' })).status, 409)
  assert.equal((await request(base, upload(mp4, 'video/mp4'), headers)).status, 400)
  assert.equal((await request(base + '/' + privateFile.id, undefined, headers)).status, 403)
  const listing = await request('/api/tools/list_media_requests', JSON.stringify({ brandId }), {
    authorization: 'Bearer ' + agent.token,
    'content-type': 'application/json',
  })
  const [job] = await listing.json()
  assert.equal(job.references.length, 1)
  const path = job.references[0].path
  assert.equal(path, base + '/' + ref.id)
  assert.deepEqual(Buffer.from(await (await request(path, undefined, headers)).arrayBuffer()), png)
  const delivery = await request(base, upload(), headers)
  assert.equal(delivery.status, 200)
  const file = await delivery.json()
  assert.ok(file.id)
  const current = await view()
  assert.equal(current.work[0].media.assetId, file.id)
  assert.equal(current.work[0].status, 'completed')
  assert.equal(current.work[0].id, task.id)
  assert.equal(current.work[0].completedBy, 'Creator')
  assert.equal(current.reviews.length, 0)
  assert.equal((await request(base, upload(), headers)).status, 403)
  assert.equal((await request(path, undefined, headers)).status, 403)
  assert.equal((await stored()).length, 3)
})

test('An agent video commits once, checks assignment on every part and cannot use another upload', async (t) => {
  const { assign, begin, part, view, base, tool, request, stored, cancel, agent } = await artist(t)
  const { task, headers } = await assign('video')
  const another = await assign('video')
  const start = await begin({}, headers)
  assert.equal(start.status, 200)
  assert.equal((await begin({}, headers)).status, 409)
  const { uploadId } = await start.json()
  const clip = movie(5 * MiB)
  const send = (id: string, i: number, h: Record<string, string>) =>
    part(id, i, clip.subarray(i * mediaPartSize, (i + 1) * mediaPartSize), h)
  assert.equal((await send(uploadId, 0, another.headers)).status, 404)
  assert.equal((await send(uploadId, 0, library)).status, 404)
  assert.equal((await send(uploadId, 0, headers)).status, 200)
  await tool('manage_work', { id: task.id, version: task.version, action: 'cancel' })
  assert.equal((await send(uploadId, 1, headers)).status, 403)
  assert.equal((await cancel(uploadId, headers)).status, 200)
  const next = await (await begin({}, another.headers)).json()
  for (const i of [0, 1, 2]) assert.equal((await send(next.uploadId, i, another.headers)).status, 200)
  const final = await (await send(next.uploadId, 2, another.headers)).json()
  assert.equal(final.id, (await view()).work[0].media.assetId)
  assert.equal((await stored()).length, 1)
  assert.deepEqual(
    Buffer.from(
      await (await request(base + '/' + final.id, undefined, { Range: 'bytes=0-35' })).arrayBuffer(),
    ),
    clip.subarray(0, 36),
  )
  const pending = await assign('video')
  const last = await (await begin({}, pending.headers)).json()
  assert.equal((await request('/api/agents/' + agent.id, undefined, {}, 'DELETE')).status, 200)
  assert.equal((await send(last.uploadId, 0, pending.headers)).status, 401)
})
