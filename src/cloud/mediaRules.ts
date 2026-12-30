import { canUseAsLogo, canUseAsFont } from '../domain/identity.js'
import { includedStorage, maxAssetBytes, MiB, uploadTooLarge } from '../domain/storage.js'
import { check, type Brand } from '../domain/types.js'
import { isVideo } from '../domain/video.js'

export const previewFileLimit = maxAssetBytes
export const previewBrandLimit = includedStorage
export const singleUploadLimit = 4 * MiB
// Keep individual requests and Convex storage writes bounded.
export const mediaPartSize = 2 * MiB
export const maxMediaParts = Math.ceil(previewFileLimit / mediaPartSize)
// Allow a complete upload and retries in a single rate-limit window.
export const mediaPartBudget = maxMediaParts + 32
export type MediaInfo = Pick<Brand['assets'][number], 'name' | 'type' | 'size'>

export function checkMedia({ name, type, size }: MediaInfo, allowFonts = false) {
  check(
    typeof name === 'string' && name.trim() && name.length <= 200 && !/[\\/\p{Cc}\p{Cs}]/u.test(name),
    'Invalid filename.',
  )
  check(
    typeof type === 'string' &&
      (canUseAsLogo({ type }) || isVideo({ type }) || (allowFonts && canUseAsFont({ type }))),
    allowFonts ? 'Choose a supported image, video or font.' : 'Choose a PNG, JPEG, WebP, MP4 or WebM file.',
  )
  check(Number.isSafeInteger(size) && size > 0, 'Choose a nonempty file.')
  check(size <= previewFileLimit, uploadTooLarge, 413)
}

export function checkSingleUpload(file: MediaInfo) {
  checkMedia(file)
  check(file.size <= singleUploadLimit, 'Upload files over 4 MiB in parts.', 413)
}
