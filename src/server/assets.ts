import { check } from '../domain/types'
import { requireMediaTask } from '../domain/mediaRequests'
import { context } from './catalog'
import { assetResponse } from './mediaResponse.js'
import { authenticate, scope, sql } from './db'
import { MiB } from '../domain/storage'
import { readStream } from './storage'

export { listAssets } from './catalog'
export { assetResponse, singleRange } from './mediaResponse.js'

export function mediaAssignment(req: Request) {
  const workId = req.headers.get('x-daoco-media-request')
  const rawVersion = req.headers.get('x-daoco-media-version')
  if (workId === null && rawVersion === null) return
  const version = Number(rawVersion)
  check(
    workId &&
      workId.length <= 128 &&
      rawVersion &&
      /^[1-9]\d*$/.test(rawVersion) &&
      Number.isSafeInteger(version),
    'Include the media request ID and its current integer version.',
  )
  return { workId, version }
}

async function authorizedAsset(req: Request, brandId: string, assetId: string) {
  const asset = await sql.begin(async (tx) => {
    const p = await authenticate(tx, req)
    const { brand, actor } = await scope(tx, p, brandId)
    // Native agents retain brand-wide file access, but a media-reference
    // transfer is always scoped to the current task and selected references.
    const task = mediaAssignment(req)
    if (task) {
      const work = requireMediaTask(context(brand, actor), task.workId, task.version)
      check(work.media.referenceIds.includes(assetId), 'Reference unavailable.', 403)
    }
    return brand.assets.find((v) => v.id === assetId)
  })
  check(asset, 'Missing file', 404)
  return asset
}

// Only small resources fit in a single base64 MCP response. Large files use
// the authorized, range-capable HTTP path returned by list_assets.
export async function getAsset(req: Request, brandId: string, assetId: string) {
  const asset = await authorizedAsset(req, brandId, assetId)
  if (asset.size > 10 * MiB) return { asset }
  const stream = await readStream(asset.key, undefined, asset.size)
  return { asset, data: new Uint8Array(await new Response(stream).arrayBuffer()) }
}

export async function serveAsset(req: Request, brandId: string, assetId: string) {
  const asset = await authorizedAsset(req, brandId, assetId)
  return assetResponse(req, asset, readStream)
}
