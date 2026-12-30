// Opt-in smoke test. Reads the public site and writes only to convex-test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { setup, call } from './cloudMcpFixture'
import type { Args } from '../src/domain/types'

test('discover and save Daoco starter files into an isolated MCP workspace', async (t) => {
  const { brandId, issue, client, f } = await setup(t)
  const { token } = await issue({ independent: true })
  const sdk = await client(token)
  const invoke = (name: string, args = {}) => call(sdk, 'call_tool', { brandId, name, arguments: args })
  const site = await invoke('extract_brand_identity', { url: 'https://daoco.org/' })
  const files = site.assets.filter((a: Args) =>
    /\/brand-brain\/(?:brief\.(?:mp4|jpg)|ui\/(?:mark\.svg|daoco\.svg|assets\/(?:brain-tour|social-tour|search-tour|daoco-(?:launch|brand|broll|reel))-[\w-]+\.(?:webp|mp4)))$/.test(
      a.url,
    ),
  )
  assert.ok(files.length > 2)
  const ids: string[] = []
  let logo = ''
  for (const { url } of files) {
    const name = new URL(url).pathname.split('/').at(-1)!
    const upload = () => invoke('upload_asset', { name, url, requestId: name })
    const result = await upload().catch(async (error) => {
      const retry = String(error).match(/AGENT_LIMIT \(uploads\)\. Retry after (\d+) seconds/)
      if (!retry || Number(retry[1]) > 60) throw error
      await wait(Number(retry[1]) * 1000 + 100)
      return upload()
    })
    ids.push(result.id)
    t.diagnostic(result.name + ' ' + result.size)
    if (name === 'mark.svg') logo = result.id
    if (name.startsWith('daoco-broll-') && name.endsWith('.mp4')) {
      const file = await invoke('get_asset', { id: result.id })
      const original = await f.app.request(file.downloadUrl)
      assert.equal(original.status, 200)
      const bytes = Buffer.from(await original.arrayBuffer())
      assert.equal(bytes.length, result.size)
      const boundary = 2 * 1024 * 1024
      const range = await f.app.request(file.downloadUrl, {
        headers: { Range: `bytes=${boundary - 8}-${boundary + 12}` },
      })
      assert.equal(range.status, 206)
      assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(boundary - 8, boundary + 13))
    }
  }
  assert.ok(logo)
  assert.equal((await invoke('list_assets')).assets.length, files.length)
  const audit = await invoke('get_brand_setup', { expectedAssetIds: ids })
  assert.deepEqual(audit.assets.missingIds, [])
  assert.ok((await invoke('prepare_identity', { logoAssetId: logo, tagline: site.headline })).confirmationUrl)
})
