import { convexToJson } from 'convex/values'
import { check, type Args } from '../domain/types.js'
import { fontExtensions } from '../domain/identity.js'
import { MiB } from '../domain/storage.js'
import { digest, gateway } from './auth.js'
import { mediaPartSize, checkMedia } from './mediaRules.js'
import { logoPng } from './logoPng.js'
import { publicFile } from './publicFile.js'

const types = [
  'image/png',
  'image/svg+xml',
  'image/jpeg',
  'image/webp',
  'video/mp4',
  'video/webm',
  ...Object.keys(fontExtensions),
]

export async function uploadAsset(assetAgentHash: string, args: Args, commandHash: string) {
  const { brandId, requestId, url, base64 } = args
  let name = args.name
  check((url !== undefined) !== (base64 !== undefined), 'Supply either a URL or file bytes.')
  const scope = { brandId, assetAgentHash, commandHash, requestId, library: true }
  // Verify this brand grant before contacting an external host. Completed
  // retries never refetch the source, even if the file has since disappeared.
  const existing = await gateway('asset:authorize', scope)
  if (existing) return existing
  let bytes: Buffer, type: string
  if (url !== undefined) {
    const file = await publicFile(url, 16 * MiB, types)
    bytes = file.bytes
    type = file.type
    check(args.type === undefined || type === args.type, 'Unexpected website file type.')
  } else {
    bytes = Buffer.from(base64, 'base64')
    check(bytes.toString('base64') === base64 && bytes.length <= MiB / 2, 'Invalid or oversized base64 file.')
    type = args.type
  }
  if (type === 'image/svg+xml') {
    bytes = await logoPng(bytes)
    name = name.replace(/\.svg$/i, '.png')
    type = 'image/png'
  }
  const file = { name, type, size: bytes.length }
  checkMedia(file, true)
  const extension = name.split('.').at(-1)?.toLowerCase()
  check(
    name.includes('.') &&
      (extension === type.split('/')[1] || (type === 'image/jpeg' && extension === 'jpg')),
    'Use a filename extension matching the file type.',
  )
  const { uploadId } = await gateway('asset:begin', { ...scope, ...file })
  try {
    for (let offset = 0; offset < bytes.length; offset += mediaPartSize) {
      const part = bytes.subarray(offset, offset + mediaPartSize)
      const result = await gateway('asset:part', {
        ...scope,
        uploadId,
        index: offset / mediaPartSize,
        hash: digest(part),
        bytes: convexToJson(Uint8Array.from(part).buffer),
      })
      if (result.id) return result
    }
    throw new Error('Incomplete file upload.')
  } catch (error) {
    await gateway('asset:cancel', { ...scope, uploadId }).catch(() => {})
    throw error
  }
}
