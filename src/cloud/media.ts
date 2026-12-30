import { convexToJson, jsonToConvex } from 'convex/values'
import { check } from '../domain/types.js'
import { assetResponse, singleRange } from '../server/mediaResponse.js'
import { digest, gateway } from './auth.js'
import { inspectMedia } from './inspectMedia.js'
import { checkSingleUpload, maxMediaParts, mediaPartSize } from './mediaRules.js'

type Scope = { brandId: string } & (
  { person: string; library?: boolean } | { agentHash: string; task: { workId: string; version: number } }
)

export async function uploadMedia(req: Request, scope: Scope) {
  check(/^multipart\/form-data;/i.test(req.headers.get('content-type') ?? ''), 'Choose one file.')
  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  check(form && [...form.keys()].length === 1 && file && typeof file !== 'string', 'Choose one file.')
  const info = { name: file.name, size: file.size, type: file.type }
  checkSingleUpload(info)
  const bytes = await file.arrayBuffer()
  inspectMedia(info, new Uint8Array(bytes))
  return gateway('asset:upload', { ...scope, ...info, bytes: convexToJson(bytes) })
}

export async function uploadPart(req: Request, scope: Scope, uploadId: string, part: string) {
  check(req.headers.get('content-type') === 'application/octet-stream', 'Expected a file part.')
  check(/^(0|[1-9]\d*)$/.test(part) && Number(part) < maxMediaParts, 'Invalid part number.')
  const bytes = await req.arrayBuffer()
  check(bytes.byteLength > 0 && bytes.byteLength <= mediaPartSize, 'Invalid part size.')
  return gateway('asset:part', {
    ...scope,
    uploadId,
    index: Number(part),
    hash: digest(new Uint8Array(bytes)),
    bytes: convexToJson(bytes),
  })
}

export async function readMedia(
  req: Request,
  scope: Scope | { brandId: string; downloadHash: string },
  assetId: string,
) {
  const target = { ...scope, assetId }
  const asset = await gateway('asset:metadata', target)
  const read = async (range?: string) => {
    const bytes = jsonToConvex(await gateway('asset:read', { ...target, range }))
    check(bytes instanceof ArrayBuffer, 'Missing file.', 404)
    return new Uint8Array(bytes)
  }
  const response = await assetResponse(req, asset, async (_, range) => {
    const { partSize } = asset
    if (!partSize) return read(range)
    // assetResponse normalized and validated the requested range. Limit each
    // private gateway read to one stored part, even for full or open-ended GETs.
    const { start, end } = range ? singleRange(range, asset.size)! : { start: 0, end: asset.size - 1 }
    let offset = start
    async function next() {
      const last = Math.min(end, offset + partSize - (offset % partSize) - 1)
      const bytes = await read(`bytes=${offset}-${last}`)
      check(bytes.length === last - offset + 1, 'Incomplete file in storage', 502)
      offset = last + 1
      return bytes
    }
    const first = await next()
    if (offset > end) return first
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first)
      },
      async pull(controller) {
        controller.enqueue(await next())
        if (offset > end) controller.close()
      },
    })
  })
  response.headers.set('Cache-Control', 'private, no-store')
  response.headers.set('Referrer-Policy', 'no-referrer')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('Cross-Origin-Resource-Policy', 'same-origin')
  return response
}
