import { test } from 'node:test'
import assert from 'node:assert/strict'
import { call, setup, origin } from './cloudMcpFixture'
import { publicAddress, publicFile } from '../src/cloud/publicFile'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ncO8AAAAASUVORK5CYII='

test('Full Brain can add and reuse private library assets through MCP with idempotent retries', async (t) => {
  const { brandId, issue, client, tool, state, cookie, f, other, role } = await setup(t)
  const { token } = await issue({ independent: true })
  const sdk = await client(token)
  const result = await call(sdk, 'search_tools', { brandId, query: 'upload_asset' })
  assert.ok(result.tools.some((tool: { name: string }) => tool.name === 'upload_asset'))
  const file = { name: 'Logo.png', type: 'image/png', base64: png, requestId: 'logo' }
  const upload = () => call(sdk, 'call_tool', { brandId, name: 'upload_asset', arguments: file })
  const saved = await upload()
  assert.ok(saved.id)
  assert.deepEqual(Object.keys(saved).sort(), ['id', 'name', 'size', 'type'])
  assert.deepEqual(await upload(), saved)
  await tool(token, 'upload_asset', { brandId, ...file, name: 'Other.png' }, 409)
  const listed = await call(sdk, 'call_tool', { brandId, name: 'list_assets', arguments: { query: 'LOGO' } })
  assert.deepEqual(listed.assets, [{ ...saved, canUseAsLogo: true }])
  const brand = await state()
  assert.equal(brand.assets.length, 1)
  assert.equal(brand.assets[0].id, saved.id)
  const download = await f.app.request(origin + '/api/brands/' + brandId + '/assets/' + saved.id, {
    headers: { cookie },
  })
  assert.equal(download.status, 200)
  assert.equal(Buffer.from(await download.arrayBuffer()).toString('base64'), png)
  await tool(token, 'upload_asset', { ...file, brandId: other }, 403)
  await tool(token, 'list_assets', { brandId: other }, 403)
  const restricted = await issue({ media: true, briefs: true, outcomes: true })
  await tool(restricted.token, 'upload_asset', { brandId, ...file }, 403)
  await tool(restricted.token, 'list_assets', { brandId }, 403)
  await role('viewer')
  await tool(token, 'upload_asset', { brandId, ...file }, 401)
})

test('library rejects invalid bytes, disguised formats and unsafe names without orphaning uploads', async (t) => {
  const { brandId, issue, tool, state, f } = await setup(t)
  const { token } = await issue({ independent: true })
  const file = { brandId, name: 'mark.png', type: 'image/png', base64: png, requestId: 'logo' }
  for (const change of [
    { base64: 'invalid!' },
    { base64: 'dGVzdA==' },
    { name: '../logo.png' },
    { name: 'logo.html' },
    { type: 'image/svg+xml' },
    { name: 'type.woff2', type: 'font/woff2' },
    { url: 'https://example.org/logo.png' },
  ])
    await tool(token, 'upload_asset', { ...file, ...change }, 400)
  assert.equal((await state()).assets.length, 0)
  assert.deepEqual(await f.t.run(({ db }) => db.query('mediaUploads').collect()), [])
  assert.deepEqual(await f.t.run(({ db }) => db.query('assetBlobs').collect()), [])
})

test('public file import only accepts domain-based HTTPS and public IPv4 destinations', async () => {
  for (const ip of [
    '127.0.0.1',
    '::1',
    '::ffff:8.8.8.8',
    '169.254.169.254',
    '10.0.0.4',
    '192.168.1.23',
    '172.31.0.1',
    '100.64.0.1',
    '168.63.129.16',
    '224.0.1.1',
    '0.0.0.0',
    '198.19.1.2',
  ])
    assert.equal(publicAddress(ip), false, ip)
  assert.equal(publicAddress('8.8.8.8'), true)
  for (const url of [
    'https://127.1',
    'https://[::1]/',
    'https://0x7f000001',
    'http://example.org/',
    'https://example.org:4000',
    'https://a:b@example.org/',
    'file:///etc/hosts',
  ])
    await assert.rejects(publicFile(url, 1024, ['image/png']), /public HTTPS/)
})

test('brand fonts are validated, listed with a family name and covered by upload budgets', async (t) => {
  const { brandId, issue, tool, state } = await setup(t)
  const { token } = await issue({ independent: true })
  const { readFile } = await import('node:fs/promises')
  const font = await readFile(
    new URL(
      '../node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2',
      import.meta.url,
    ),
  )
  const file = {
    brandId,
    name: 'Instrument-Serif.woff2',
    type: 'font/woff2',
    base64: font.toString('base64'),
    requestId: 'font',
  }
  const saved = await tool(token, 'upload_asset', file)
  const listing = await tool(token, 'list_assets', { brandId })
  assert.deepEqual(listing.assets, [{ ...saved, canUseAsLogo: false, font: 'Instrument Serif' }])
  for (let i = 1; i < 12; i++)
    await tool(token, 'upload_asset', {
      brandId,
      name: i + '.png',
      type: 'image/png',
      base64: png,
      requestId: 'image' + i,
    })
  await tool(token, 'upload_asset', { ...file, requestId: 'thirteenth' }, 429)
  assert.deepEqual(await tool(token, 'upload_asset', file), saved)
  assert.equal((await state()).assets.length, 12)
})

test('flat SVG marks become usable PNGs. Active and external content never enters the library', async (t) => {
  const { brandId, issue, tool, state } = await setup(t)
  const { token } = await issue({ independent: true })
  const svg = (body: string) => Buffer.from('<svg viewBox="0 0 10 20">' + body + '</svg>').toString('base64')
  const path = '<path fill="#6a5cfe" d="M0 0L10 0L10 20Z"/>'
  const file = { brandId, name: 'mark.svg', type: 'image/svg+xml', requestId: 'mark', base64: svg(path) }
  for (const unsafe of ['<script/>', '<image href="file:///tmp/test"/>', '<use href="#a"/>']) {
    await tool(token, 'upload_asset', { ...file, base64: svg(path + unsafe) }, 400)
  }
  const result = await tool(token, 'upload_asset', file)
  assert.equal(result.name, 'mark.png')
  assert.equal(result.type, 'image/png')
  assert.equal((await state()).assets.length, 1)
  const audit = await tool(token, 'get_brand_setup', { brandId, expectedAssetIds: [result.id] })
  assert.deepEqual(audit.assets.missingIds, [])
  const identity = await tool(token, 'prepare_identity', { brandId, logoAssetId: result.id })
  assert.ok(identity.confirmationUrl)
})

test('get_asset returns a revocable single-file download with HEAD, ranges and original bytes', async (t) => {
  const { brandId, other, client, issue, tool, f, role, cookie } = await setup(t)
  const { token } = await issue({ independent: true })
  const sdk = await client(token)
  const search = await call(sdk, 'search_tools', { brandId, query: 'download B-roll for video editing' })
  assert.equal(search.tools[0].name, 'get_asset')
  const file = await tool(token, 'upload_asset', {
    brandId,
    name: 'Still.png',
    type: 'image/png',
    base64: png,
    requestId: 'still',
  })
  const get = () => call(sdk, 'call_tool', { brandId, name: 'get_asset', arguments: { id: file.id } })
  const result = await get()
  const url = result.downloadUrl
  assert.ok(url.startsWith(origin + '/api/brands/' + brandId + '/assets/' + file.id + '/download?ticket='))
  assert.ok(!url.includes(token))
  assert.ok(Date.parse(result.expiresAt) > Date.now())
  const head = await f.app.request(url, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(file.size))
  assert.equal(head.headers.get('accept-ranges'), 'bytes')
  const original = await f.app.request(url)
  assert.match(original.headers.get('cache-control')!, /no-store/)
  assert.equal(Buffer.from(await original.arrayBuffer()).toString('base64'), png)
  const range = await f.app.request(url, { headers: { Range: 'bytes=2-11' } })
  assert.equal(range.status, 206)
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), Buffer.from(png, 'base64').subarray(2, 12))
  assert.equal((await f.app.request(url, { headers: { Range: 'bytes=999-' } })).status, 416)
  for (const bad of [
    url.replace(brandId, other),
    url.replace(file.id, 'missing'),
    url.split('?')[0],
    url + 'x',
  ]) {
    assert.equal((await f.app.request(bad, { headers: { cookie } })).status, 403)
  }
  await tool(token, 'get_asset', { id: file.id, brandId: other }, 403)
  await tool(token, 'get_asset', { id: 'missing', brandId }, 404)
  await tool((await issue({ media: true })).token, 'get_asset', { brandId, id: file.id }, 403)
  await f.t.run(async ({ db }) => {
    const row = (await db.query('tickets').collect()).find((r) => r.key.startsWith('download:'))!
    await db.patch(row._id, { expires: Date.now() - 1 })
  })
  assert.equal((await f.app.request(url)).status, 403)
  const fresh = await get()
  assert.notEqual(fresh.downloadUrl, url)
  await role('viewer')
  assert.equal((await f.app.request(fresh.downloadUrl)).status, 401)
})
