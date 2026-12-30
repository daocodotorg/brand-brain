import { inspectMedia, matchesFontHeader } from '../cloud/inspectMedia.js'
import { canUseAsFont, canUseAsLogo, fontExtensions } from '../domain/identity.js'
import { videoExtensions } from '../domain/video.js'
import { maxAssetBytes, uploadTooLarge } from '../domain/storage.js'
import { check } from '../domain/types.js'
import { Mp4Header, WebmHeader } from './video.js'

export const mimeExtensions = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  ...fontExtensions,
  ...videoExtensions,
} as const

// The same checks run on incoming uploads, full backups and restores.
export function assetCheck(type: string, delivery?: { kind: 'image' | 'video'; name: string }) {
  check(Object.hasOwn(mimeExtensions, type), 'Unsupported file type')
  const video = type === 'video/mp4' ? new Mp4Header() : type === 'video/webm' ? new WebmHeader() : undefined
  if (delivery)
    check(delivery.kind === 'image' ? canUseAsLogo({ type }) : video, 'Choose the requested media type.')
  const font = canUseAsFont({ type })
  const prefix = Buffer.alloc(font || delivery?.kind === 'image' ? 48 : 0)
  let size = 0
  return {
    write(chunk: Uint8Array) {
      check(size + chunk.length <= maxAssetBytes, uploadTooLarge, 413)
      if (size < prefix.length) prefix.set(chunk.subarray(0, prefix.length - size), size)
      if (video) check(video.write(chunk), 'Invalid or mismatched video header')
      size += chunk.length
    },
    finish(expectedSize?: number) {
      if (expectedSize !== undefined)
        check(
          size === expectedSize,
          'An attachment changed during export or restore. Retry the transfer.',
          409,
        )
      check(size, 'Choose a file that isn’t empty.')
      const header = prefix.subarray(0, size)
      if (delivery?.kind === 'image') inspectMedia({ name: delivery.name, type, size }, header)
      if (font) check(matchesFontHeader(type, header, size), 'Invalid or mismatched font header')
      if (video) check(video.valid(), 'Invalid or mismatched video header')
      return size
    },
  }
}
