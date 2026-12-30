import { assetCheck } from '../src/server/assetCheck'
import { maxAssetBytes, MiB } from '../src/domain/storage'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate'
import { exportBrand, exportStream, importBrand, importStream, withoutFiles } from '../src/server/archive'
import { canUseAsFont, fontAssetName } from '../src/domain/identity'
import type { Actor, Brand } from '../src/domain/types'

import { knowledgeTools, resolveRecord, saveRecord } from '../src/domain/knowledge'
import { reviewTools } from '../src/domain/reviews'
import { workTools } from '../src/domain/work'

const timestamp = '2023-12-28T12:00:00Z'
const actor: Actor = { id: 'person-1', name: 'Sam', kind: 'person', role: 'owner' }
const payload = strToU8('Coffee beans ☕')
const sample = (): Brand => ({
  id: 'original',
  name: 'Finca',
  version: 17,
  createdAt: timestamp,
  entries: [{ id: 'voice', section: 'guidelines', title: 'Voice', body: 'Warm and specific.', version: 1 }],
  settings: {
    identity: { colors: ['#123456', '#ffffff', '#eeeeee'], font: 'Georgia', tagline: 'Good morning' },
    reviewPolicy: { version: 1, default: 'activity', approver: 'editor', history: [], sections: {} },
    secret: 'hidden-api-key',
  },
  work: [
    {
      id: 'launch',
      title: 'Launch',
      status: 'claimed',
      version: 3,
      generation: 9,
      createdBy: 'person-1',
      assigneeId: 'writer',
      claimantId: 'writer',
      expiresAt: '2030-01-01',
      checkpoint: 'First draft ready',
      offer: { to: 'worker' },
    },
  ],
  agents: [{ id: 'agent-1', name: 'Writer' }],
  messages: [
    { id: 'one', to: 'agent-1', body: 'Private note', workId: 'launch' },
    {
      id: 'two',
      at: timestamp,
      to: null,
      workId: 'launch',
      body: 'Ready',
      from: actor.id,
      author: actor.name,
    },
  ],
  reviews: [
    {
      id: 'signoff',
      title: 'Review',
      kind: 'content',
      version: 1,
      status: 'waiting',
      body: 'Draft',
      submittedBy: actor,
      createdAt: timestamp,
      updatedAt: timestamp,
      decisions: [],
      revisions: [],
      rule: 'ask',
      policyVersion: 0,
    },
  ],
  events: [{ id: 'evt', at: timestamp, actor, action: 'work.created', detail: 'Launch' }],
  assets: [
    { id: 'asset-1', name: 'Résumé.txt', type: 'text/plain', size: payload.length, key: 'original/asset-1' },
  ],
  playbooks: [
    {
      id: 'copy',
      origin: 'brand',
      recordType: 'playbook',
      versions: [
        {
          kind: 'skill',
          version: 1,
          title: 'Copy',
          body: 'Edit for clarity.',
          steps: [],
          summary: 'When editing',
          status: 'published',
          createdAt: timestamp,
          by: actor.name,
        },
      ],
    },
  ],
})
const exported = () =>
  exportBrand(sample(), async (key) => {
    assert.equal(key, 'original/asset-1')
    return payload
  })

test('portable ZIP contains readable files and no live authority or private notes', async () => {
  const zip = await exported()
  const files = unzipSync(zip)
  assert.match(strFromU8(files['brand/book.md']), /Warm and specific/)
  assert.match(strFromU8(files['playbooks/copy/SKILL.md']), /Edit for clarity/)
  assert.deepEqual(files['library/asset-1.txt'], payload)
  const raw = Object.values(files)
    .map((f) => strFromU8(f))
    .join('')
  assert.doesNotMatch(raw, /hidden-api-key|Private note|original\/asset-1|agent-1|assigneeId|reviewPolicy/)
  const restored = await importBrand(zip, 'new', async (key, bytes) => {
    assert.equal(key, 'new/asset-1')
    assert.deepEqual(bytes, payload)
  })
  assert.equal(restored.id, 'new')
  assert.deepEqual(restored.settings.identity, sample().settings.identity)
  assert.equal(restored.entries[0].body, 'Warm and specific.')
  assert.equal(restored.assets[0].key, 'new/asset-1')
  assert.equal(restored.work[0].status, 'paused')
  assert.equal(restored.work[0].generation, 10)
  assert.equal(restored.work[0].claimantId, null)
  assert.equal(restored.work[0].checkpoint, 'First draft ready')
  assert.equal(restored.reviews[0].status, 'archived')
  assert.equal(restored.reviews[0].originalStatus, 'waiting')
  assert.equal(restored.messages.length, 1)
  assert.deepEqual(restored.agents, [])
  assert.equal(restored.playbooks[0].versions[0].body, 'Edit for clarity.')
  await exportBrand(restored, async (key) => {
    assert.equal(key, 'new/asset-1')
    return payload
  })
})

test('modification, missing assets, path traversal and unknown format fail before writes', async () => {
  const zip = await exported()
  let writes = 0
  const write = async () => {
    writes++
  }
  for (const modify of [
    (f: Record<string, Uint8Array>) => f['library/asset-1.txt'][0]++,
    (f: Record<string, Uint8Array>) => delete f['library/asset-1.txt'],
    (f: Record<string, Uint8Array>) => (f['../unsafe'] = payload),
    (f: Record<string, Uint8Array>) => (f['manifest.json'] = strToU8('{}')),
  ]) {
    const files = unzipSync(zip)
    modify(files)
    await assert.rejects(importBrand(zipSync(files, { level: 0 }), 'new', write))
  }
  await assert.rejects(importBrand(zip, 'original', write))
  await assert.rejects(importBrand(zipSync(unzipSync(zip), { level: 6 }), 'new', write))
  await assert.rejects(importBrand(strToU8('not zip'), 'new', write))
  assert.equal(writes, 0)
})

function repack(files: Record<string, Uint8Array>) {
  const manifest = JSON.parse(strFromU8(files['manifest.json']))
  for (const metadata of manifest.files) {
    const content = files[metadata.path]
    metadata.sha256 = createHash('sha256').update(content).digest('hex')
    metadata.bytes = content.length
  }
  files['manifest.json'] = strToU8(JSON.stringify(manifest))
  return zipSync(files, { level: 0 })
}

test('an archive writer cannot bypass schema checks with matching checksums', async () => {
  const files = unzipSync(await exported())
  const entry = 'library/index.json'
  const assets = JSON.parse(strFromU8(files[entry]))
  assets[0].id = '../escape'
  files[entry] = strToU8(JSON.stringify(assets))
  await assert.rejects(
    importBrand(repack(files), 'new', async () => {
      assert.fail('Should not upload')
    }),
    /Invalid brand snapshot/,
  )
})

test('missing source assets never silently produce a partial export', async () => {
  await assert.rejects(
    exportBrand(sample(), async () => new Uint8Array()),
    /changed during export/,
  )
})

test('actual domain revisions, signals, work and feedback survive a portable round trip', async () => {
  const brand = sample()
  const ctx = { brand, actor, now: timestamp, event: () => {} }
  const record = saveRecord(ctx, { title: 'Monthly', section: 'profile', key: 'us/basic', body: '$49' })
  saveRecord(ctx, {
    id: record.id,
    baseVersion: 1,
    title: 'Monthly',
    section: 'profile',
    body: '$59',
    effectiveFrom: '2099-01-01',
  })
  const insight = knowledgeTools.record_signal.run(ctx, {
    title: 'Launch',
    body: 'More enquiries',
    source: 'Internal notes',
    tags: ['ads'],
  })
  const item = workTools.create_work.run(ctx, { title: 'Budget', description: 'Collect receipts' })
  const pending = reviewTools.request_review.run(ctx, { title: 'Price', body: 'Rate change' })
  reviewTools.decide_review.run(ctx, {
    id: pending.id,
    version: 1,
    decision: 'changes_requested',
    comment: 'Check date',
  })
  const bytes = await exportBrand(brand, async () => payload)
  const files = unzipSync(bytes)
  assert.match(strFromU8(files['brand/book.md']), /\$49/)
  assert.doesNotMatch(strFromU8(files['brand/book.md']), /\$59/)
  const restored = await importBrand(bytes, 'fresh', async () => {})
  const price = restored.entries.find((e) => e.id === record.id)!
  assert.equal(resolveRecord(price, '2027-01-01T00:00:00Z')?.body, '$49')
  assert.equal(resolveRecord(price, '2099-01-01T00:00:00Z')?.body, '$59')
  assert.equal(price.key, 'us/basic')
  assert.equal(restored.entries.find((e) => e.id === insight.id)?.signal.observedAt, timestamp)
  assert.equal(restored.work.find((w) => w.id === item.id)?.status, 'paused')
  const imported = restored.reviews.find((r) => r.id === pending.id)!
  assert.equal(imported.decisions[0].comment, 'Check date')
  assert.throws(() =>
    reviewTools.decide_review.run(
      { ...ctx, brand: restored },
      { id: pending.id, version: imported.version, decision: 'approved' },
    ),
  )
})

test('restored workflows keep their step links and need a new claim before resuming', async () => {
  const brand = sample()
  const ctx = { brand, actor, now: timestamp, event: () => {} }
  const step = workTools.create_work.run(ctx, { title: 'Write', dependsOn: ['launch'] })
  brand.playbooks.push({
    recordType: 'run',
    id: 'run',
    playbookId: 'lib-wf-conversion',
    playbookVersion: 1,
    title: 'Conversion',
    context: 'Launch',
    startedAt: timestamp,
    by: actor.name,
    steps: [{ workId: step.id, title: step.title }],
  })
  const bytes = await exportBrand(brand, async () => payload)
  const restored = await importBrand(bytes, 'fresh', async () => {})
  assert.equal(restored.work[0].status, 'paused')
  assert.equal(restored.playbooks.at(-1).steps[0].workId, restored.work[0].id)
  assert.deepEqual(restored.work[0].dependsOn, ['launch'])
  assert.throws(() =>
    workTools.claim_work.run({ ...ctx, brand: restored }, { id: step.id, version: restored.work[0].version }),
  )
  brand.work[1].dependsOn = [step.id]
  await assert.rejects(
    exportBrand(brand, async () => payload),
    /Invalid dependency/,
  )
})

test('attachment quotas are enforced before reading any blobs', async () => {
  const brand = sample()
  brand.assets = Array.from({ length: 11 }, (_, i) => ({
    ...brand.assets[0],
    id: 'asset-' + i,
    size: 10 * 1024 * 1024,
  }))
  await assert.rejects(
    exportBrand(brand, async () => {
      assert.fail('Should not read')
    }),
    /exceed 100 MB/,
  )
})

test('imports include restored brand data in the quota before writing attachments', async () => {
  const brand = sample()
  const zip = await exportBrand(brand, async () => payload)
  await assert.rejects(
    importBrand(zip, 'fresh', async () => assert.fail('unexpected write'), payload.length),
    { status: 413, message: /Brand exceeds/ },
  )
})

test('brand logo and typefaces travel with the archive and require a local image', async () => {
  const brand = sample()
  const snapshot = () => exportBrand(brand, async () => payload)
  brand.settings.identity = {
    ...brand.settings.identity,
    font: 'Instrument Serif',
    bodyFont: 'Instrument Sans',
    logoAssetId: 'asset-1',
  }
  await assert.rejects(snapshot(), /logo must reference an image/)
  brand.assets[0].type = 'image/png'
  brand.assets[0].name = 'logo.png'
  const restored = await importBrand(await snapshot(), 'copy', async () => {})
  assert.deepEqual(restored.settings.identity, brand.settings.identity)
  assert.equal(restored.assets[0].key, 'copy/asset-1')
  brand.settings.identity.logoAssetId = 'missing'
  await assert.rejects(snapshot(), /logo must reference an image/)
})

// Minimal container headers with room for one table and its data.
function fontBytes(signature: string) {
  const bytes = new Uint8Array(96)
  bytes.set(strToU8(signature))
  const header = new DataView(bytes.buffer)
  if (signature.startsWith('wOF')) {
    header.setUint32(4, 0x00010000)
    header.setUint32(8, bytes.length)
    header.setUint16(12, 1)
  } else header.setUint16(4, 1)
  return bytes
}

const fonts = {
  woff2: fontBytes('wOF2'),
  woff: fontBytes('wOFF'),
  ttf: fontBytes('\x00\x01\x00\x00'),
  otf: fontBytes('OTTO'),
}

test('font uploads require an allowed type, matching header and bounded size', async () => {
  const upload = async (bytes: Uint8Array, type: string) => {
    const inspect = assetCheck(type)
    for (const byte of bytes) inspect.write(Uint8Array.of(byte))
    return inspect.finish()
  }
  for (const [ext, bytes] of Object.entries(fonts)) {
    const type = 'font/' + ext
    assert.ok(canUseAsFont({ type }))
    assert.equal(await upload(bytes, type), bytes.length)
    await assert.rejects(upload(bytes.slice(0, 4), type), /font header/)
    for (const other of Object.values(fonts)) {
      if (bytes !== other) await assert.rejects(upload(other, type), /font header/)
    }
  }
  for (const type of ['font/svg', 'image/svg+xml', 'application/octet-stream', 'constructor']) {
    assert.equal(canUseAsFont({ type }), false)
    await assert.rejects(upload(fonts.woff2, type), /Unsupported file type/)
  }
  await assert.rejects(upload(fonts.woff2.slice(0, -1), 'font/woff2'), /font header/)
  await assert.rejects(upload(new Uint8Array(), 'font/ttf'), /empty/)
})

async function fontArchive() {
  const brand = sample()
  const blobs = new Map([['original/asset-1', payload]])
  for (const [ext, bytes] of Object.entries(fonts)) {
    const key = 'original/' + ext
    brand.assets.push({
      id: ext,
      name: 'Café_Display-' + ext + '.' + ext,
      size: bytes.length,
      type: 'font/' + ext,
      key,
    })
    blobs.set(key, bytes)
  }
  brand.settings.identity = {
    ...brand.settings.identity,
    font: 'Café Display woff2',
    fontAssetId: 'woff2',
    bodyFont: 'Café Display otf',
    bodyFontAssetId: 'otf',
  }
  const zip = await exportBrand(brand, async (key) => blobs.get(key)!)
  return { zip, brand, blobs }
}

test('local font names, asset references and original bytes survive a portable round trip', async () => {
  const { zip, brand, blobs } = await fontArchive()
  const files = unzipSync(zip)
  for (const [ext, bytes] of Object.entries(fonts))
    assert.deepEqual(files['library/' + ext + '.' + ext], bytes)
  const writes = new Map<string, Uint8Array>()
  const restored = await importBrand(zip, 'copy', async (key, bytes) => {
    writes.set(key, bytes)
  })
  assert.deepEqual(restored.settings.identity, brand.settings.identity)
  for (const asset of restored.assets) {
    assert.equal(asset.key, 'copy/' + asset.id)
    assert.deepEqual(writes.get(asset.key), blobs.get('original/' + asset.id))
  }
  assert.equal(fontAssetName(restored.assets[1]), restored.settings.identity.font)
})

test('recomputed checksums cannot hide an invalid font, size or reference before restore', async () => {
  const { zip } = await fontArchive()
  let writes = 0
  const restore = (files: Record<string, Uint8Array>) =>
    importBrand(repack(files), 'copy', async () => {
      writes++
    })
  const files = unzipSync(zip)
  files['library/otf.otf'] = fonts.ttf
  await assert.rejects(restore(files), /font header/)
  const oversized = unzipSync(zip)
  const index = JSON.parse(strFromU8(oversized['library/index.json']))
  index.at(-1).size = maxAssetBytes + 1
  oversized['library/index.json'] = strToU8(JSON.stringify(index))
  await assert.rejects(restore(oversized), /Invalid brand snapshot/)
  for (const change of [
    { fontAssetId: undefined },
    { fontAssetId: 'another-brand' },
    { font: 'Résumé', fontAssetId: 'asset-1' },
    { font: 'Georgia' },
    { bodyFont: undefined },
    { bodyFontAssetId: undefined },
    { bodyFontAssetId: 'woff2' },
  ]) {
    const invalid = unzipSync(zip)
    const profile = JSON.parse(strFromU8(invalid['brand/profile.json']))
    Object.assign(profile.settings.identity, change)
    invalid['brand/profile.json'] = strToU8(JSON.stringify(profile))
    await assert.rejects(restore(invalid), /font/)
  }
  assert.equal(writes, 0)
})

test('a content-only transfer keeps the source intact, skips all file reads and restores with built-in fonts', async () => {
  const { brand } = await fontArchive()
  const light = withoutFiles(brand)
  assert.ok(brand.assets.length)
  assert.ok(brand.settings.identity?.fontAssetId)
  assert.equal(light.assets.length, 0)
  const zip = await exportBrand(light, async () => assert.fail('unexpected file read'))
  const restored = await importBrand(zip, 'copy', async () => assert.fail('unexpected write'))
  assert.equal(restored.settings.identity?.font, 'Inter')
  assert.equal(restored.settings.identity?.fontAssetId, undefined)
  assert.equal(restored.settings.identity?.bodyFontAssetId, undefined)
  assert.equal(restored.entries.length, brand.entries.length)
})
test('the streaming writer checks the 25 GB allowance before reading files', async () => {
  const brand = sample()
  brand.assets = Array.from({ length: 26 }, (_, i) => ({
    ...brand.assets[0],
    id: 'item-' + i,
    size: maxAssetBytes,
  }))
  assert.throws(
    () => exportStream(brand, async () => assert.fail('read before capacity check')),
    /exceed 25 GB/,
  )
})

// Opt in on a machine with 5 GiB of private temporary disk to exercise
// actual ZIP64 offsets and the same file reader used by Hosted restores.
if (process.env.BRAIN_ZIP64_TEST === '1')
  test('a portable export exceeding 4 GiB restores every attachment', async () => {
    const { mkdtemp, open, rm } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const dir = await mkdtemp(join(tmpdir(), 'brain-test-'))
    const path = join(dir, 'large.zip')
    try {
      const brand = sample()
      const chunk = new Uint8Array(MiB)
      brand.assets = Array.from({ length: 4 }, (_, i) => ({
        ...brand.assets[0],
        id: 'asset-' + i,
        size: maxAssetBytes,
      }))
      const source = async () => {
        let remaining = maxAssetBytes
        return new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!remaining) return controller.close()
            controller.enqueue(chunk)
            remaining -= chunk.length
          },
        })
      }
      const { Readable } = await import('node:stream')
      const { pipeline } = await import('node:stream/promises')
      const { createWriteStream } = await import('node:fs')
      await pipeline(
        Readable.fromWeb(exportStream(brand, source) as import('node:stream/web').ReadableStream<Uint8Array>),
        createWriteStream(path, { flags: 'wx', mode: 0o600 }),
      )
      const file = await open(path, 'r')
      try {
        assert.ok((await file.stat()).size > 2 ** 32)
        let count = 0
        const copy = await importStream(file, 'copy', async (_, content) => {
          let size = 0
          await content.pipeTo(
            new WritableStream({
              write(part) {
                assert.ok(part.length < maxAssetBytes)
                size += part.length
              },
            }),
          )
          assert.equal(size, maxAssetBytes)
          count++
        })
        assert.equal(count, 4)
        assert.equal(copy.assets.length, 4)
      } finally {
        await file.close()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
