import { assetCheck } from '../src/server/assetCheck'
import { maxAssetBytes } from '../src/domain/storage'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate'
import { isVideo, videoExtensions } from '../src/domain/video'
import { exportBrand, importBrand } from '../src/server/archive'
import { assetResponse, listAssets } from '../src/server/assets'
import { empty } from '../src/server/db'

// Minimal container fixtures. The server inspects headers without decoding frames.
const mp4 = Uint8Array.from(
  Buffer.from(
    '000000146674797069736f6d000002006d703432' + // ftyp
      '0000000c6d6f6f7600000001' + // moov
      '0000000c6d64617401020304', // mdat
    'hex',
  ),
)
const webm = Uint8Array.from(Buffer.from('1a45dfa3874282847765626d18538067820102', 'hex'))
const clips = { 'video/mp4': mp4, 'video/webm': webm }
const upload = async (type: string, bytes: Uint8Array) => {
  const inspect = assetCheck(type)
  for (const byte of bytes) inspect.write(Uint8Array.of(byte))
  return inspect.finish()
}

test('video uploads require matching MP4 or WebM containers and retain the upload limits', async () => {
  for (const [type, bytes] of Object.entries(clips)) {
    assert.ok(isVideo({ type }))
    assert.equal(await upload(type, bytes), bytes.length)
    for (const invalid of [bytes.slice(0, 8), bytes === mp4 ? webm : mp4, strToU8('invalid')])
      await assert.rejects(upload(type, invalid), /video header/)
  }
  const quicktime = mp4.slice()
  quicktime.set(strToU8('qt  '), 8)
  await assert.rejects(upload('video/mp4', quicktime), /video header/)
  await assert.rejects(upload('video/mp4', mp4.slice(0, -1)), /video header/)
  const otherEbml = webm.slice()
  otherEbml.set(strToU8('test'), 8)
  await assert.rejects(upload('video/webm', otherEbml), /video header/)
  assert.equal(isVideo({ type: 'video/quicktime' }), false)
  await assert.rejects(upload('video/quicktime', quicktime), /Unsupported/)
  const inspect = assetCheck('video/webm')
  const part = new Uint8Array(1024 ** 2)
  part.set(webm)
  for (let i = 0; i < 1024; i++) inspect.write(part)
  assert.equal(inspect.finish(), maxAssetBytes)
  assert.throws(() => inspect.write(Uint8Array.of(1)), /1 GB/)
})

test('WebM inspection follows a multi-byte EBML header length across chunks', () => {
  const header = Buffer.concat([Buffer.from('1a45dfa34080', 'hex'), Buffer.alloc(121), webm.subarray(5)])
  for (let split = 0; split <= header.length; split++) {
    const check = assetCheck('video/webm')
    check.write(header.subarray(0, split))
    check.write(header.subarray(split))
    assert.equal(check.finish(), header.length)
  }
  const badSegment = header.slice()
  badSegment[134] = 0
  assert.throws(() => assetCheck('video/webm').write(badSegment), /video header/)
})

test('MP4 inspection handles extended sizes, trailing movie metadata and open-ended media', async () => {
  const header = mp4.subarray(0, 20)
  const movie = mp4.subarray(20, 32)
  const extended = Buffer.from('000000016d646174000000000000001401020304', 'hex')
  const bytes = Buffer.concat([header, extended, movie])
  assert.equal(await upload('video/mp4', bytes), bytes.length)
  const openEnded = mp4.slice()
  openEnded.fill(0, 32, 36)
  assert.equal(await upload('video/mp4', openEnded), openEnded.length)
  for (const invalid of [bytes.subarray(0, 35), bytes.subarray(0, 39), openEnded.subarray(0, 40)]) {
    await assert.rejects(upload('video/mp4', invalid), /video header/)
  }
})

test('private video URIs and original bytes survive archives, which recheck the headers before writing', async () => {
  const brand = empty('Films')
  const byKey = new Map<string, Uint8Array>()
  for (const [type, ext] of Object.entries(videoExtensions)) {
    const bytes = clips[type as keyof typeof clips]
    const key = brand.id + '/' + ext
    brand.assets.push({ id: ext, key, type, name: 'Clip.' + ext, size: bytes.length })
    byKey.set(key, bytes)
  }
  const zip = await exportBrand(brand, async (key) => byKey.get(key)!)
  const restored = await importBrand(zip, 'copy', async (key, bytes) => {
    assert.deepEqual(bytes, byKey.get(key.replace('copy/', brand.id + '/')))
  })
  for (const item of listAssets(restored)) {
    assert.equal(item.uri, 'brain://brands/copy/assets/' + item.id)
    assert.equal(item.type, 'video/' + item.id)
    assert.equal('key' in item, false)
  }
  const files = unzipSync(zip)
  const path = 'library/webm.webm'
  files[path][0] = 0
  const manifest = JSON.parse(strFromU8(files['manifest.json']))
  manifest.files.find((file: { path: string }) => file.path === path).sha256 = createHash('sha256')
    .update(files[path])
    .digest('hex')
  files['manifest.json'] = strToU8(JSON.stringify(manifest))
  await assert.rejects(
    importBrand(zipSync(files, { level: 0 }), 'other', async () => {
      assert.fail('No file should be written')
    }),
    /video header/,
  )
})

const asset = { id: 'v', key: 'a/v', name: 'Café.mp4', type: 'video/mp4', size: mp4.length }
const request = (range?: string, method = 'GET') =>
  new Request('https://example.test/api/brands/a/assets/v', {
    method,
    headers: range ? { Range: range } : {},
  })

test('playback fetches just the requested bytes for probes, seeks, suffixes and clipped ranges', async () => {
  for (const [range, first, last] of [
    ['bytes=0-1', 0, 1],
    ['bytes=0-', 0, mp4.length - 1],
    ['bytes=12-', 12, mp4.length - 1],
    ['bytes=2-10000', 2, mp4.length - 1],
    ['bytes=-3', mp4.length - 3, mp4.length - 1],
    ['bytes=-200', 0, mp4.length - 1],
  ] as const) {
    const body = mp4.slice(first, last + 1)
    const res = await assetResponse(request(range), asset, async (key, wanted) => {
      assert.equal(key, asset.key)
      assert.equal(wanted, `bytes=${first}-${last}`)
      return body
    })
    assert.equal(res.status, 206)
    assert.equal(res.headers.get('Content-Range'), `bytes ${first}-${last}/${mp4.length}`)
    assert.equal(res.headers.get('Content-Length'), String(body.length))
    assert.equal(res.headers.get('Accept-Ranges'), 'bytes')
    assert.equal(res.headers.get('Content-Type'), 'video/mp4')
    assert.equal(res.headers.get('Content-Disposition'), "inline; filename*=UTF-8''Caf%C3%A9.mp4")
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), body)
  }
})

test('HEAD and invalid or unsupported byte ranges avoid storage reads', async () => {
  const noRead = async () => assert.fail('Unexpected storage read')
  const head = await assetResponse(request(undefined, 'HEAD'), asset, noRead)
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('Content-Length'), String(mp4.length))
  assert.equal(head.headers.get('Accept-Ranges'), 'bytes')
  assert.equal(head.body, null)
  for (const range of ['bytes=9-2', 'bytes=-0', 'bytes=-', 'bytes=0-2,4-7', 'bytes=' + mp4.length + '-']) {
    const res = await assetResponse(request(range), asset, noRead)
    assert.equal(res.status, 416)
    assert.equal(res.headers.get('Content-Range'), 'bytes */' + mp4.length)
    assert.equal(res.body, null)
  }
})

test('whole videos and images stay inline while documents keep download disposition', async () => {
  for (const type of ['video/mp4', 'video/webm', 'image/png', 'application/pdf', 'text/plain']) {
    const req = request()
    const res = await assetResponse(req, { ...asset, type }, async (_, range) => {
      assert.equal(range, undefined)
      return mp4
    })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('Content-Type'), type)
    assert.match(
      res.headers.get('Content-Disposition')!,
      /^(video|image)/.test(type) ? /^inline/ : /^attachment/,
    )
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), mp4)
  }
})
