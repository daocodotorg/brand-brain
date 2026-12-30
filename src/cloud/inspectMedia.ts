import { check } from '../domain/types.js'
import { canUseAsFont } from '../domain/identity.js'
import { isVideo } from '../domain/video.js'
import { Mp4Header, WebmHeader } from '../server/video.js'
import type { MediaInfo } from './mediaRules.js'

// Inspect the container header without decoding or decompressing the font.
export function matchesFontHeader(type: string, bytes: Uint8Array, size: number) {
  if (bytes.length < 12) return false
  const signature = String.fromCharCode(...bytes.subarray(0, 4))
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (type === 'font/woff' || type === 'font/woff2') {
    const woff2 = type === 'font/woff2'
    const headerSize = woff2 ? 48 : 44
    if (signature !== (woff2 ? 'wOF2' : 'wOFF') || bytes.length < headerSize) return false
    const tables = header.getUint16(12)
    // WOFF2 directory entries use at least two bytes (flags and original length).
    return header.getUint32(8) === size && tables > 0 && headerSize + tables * (woff2 ? 2 : 20) < size
  }
  const tables = header.getUint16(4)
  if (!tables || 12 + tables * 16 >= size) return false
  if (type === 'font/otf') return signature === 'OTTO'
  return type === 'font/ttf' && (header.getUint32(0) === 0x00010000 || signature === 'true')
}

type VideoState = ReturnType<Mp4Header['snapshot'] | WebmHeader['snapshot']>

// These files are served inline. Match the declared container without decoding
// frames or pixels. All supported image signatures fit in the first part.
function matchesImage({ type, size }: MediaInfo, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end))
  switch (type) {
    case 'image/png':
      return (
        bytes.length >= 33 &&
        view.getUint32(0) === 0x89504e47 &&
        view.getUint32(4) === 0x0d0a1a0a &&
        view.getUint32(8) === 13 &&
        text(12, 16) === 'IHDR' &&
        view.getUint32(16) > 0 &&
        view.getUint32(20) > 0
      )
    case 'image/jpeg':
      return (
        bytes.length >= 8 &&
        view.getUint16(0) === 0xffd8 &&
        bytes[2] === 0xff &&
        bytes[3] !== 0 &&
        bytes[3] !== 0xd9 &&
        view.getUint16(4) >= 2 &&
        view.getUint16(4) + 4 <= size
      )
    case 'image/webp':
      return (
        bytes.length > 20 &&
        text(0, 4) === 'RIFF' &&
        view.getUint32(4, true) === size - 8 &&
        view.getUint32(16, true) > 0 &&
        view.getUint32(16, true) <= size - 20 &&
        /^WEBPVP8[ LX]$/.test(text(8, 16))
      )
    default:
      return false
  }
}

export function inspectMedia(file: MediaInfo, bytes: Uint8Array, offset = 0, state?: VideoState) {
  const invalid = 'Invalid or mismatched media header.'
  if (!isVideo(file)) {
    if (offset === 0)
      check(
        canUseAsFont(file) ? matchesFontHeader(file.type, bytes, file.size) : matchesImage(file, bytes),
        invalid,
      )
    return
  }
  const header =
    file.type === 'video/mp4'
      ? new Mp4Header(state && 'header' in state ? state : undefined)
      : new WebmHeader(state && 'offset' in state ? state : undefined)
  check(header.write(bytes) && (offset + bytes.length < file.size || header.valid()), invalid)
  return header.snapshot()
}
