import { check, type Brand } from '../domain/types.js'
import { isVideo } from '../domain/video.js'

export function singleRange(range: string, size: number) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(range.trim())
  if (!parts || (!parts[1] && !parts[2])) return null
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]))
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1
  return start <= end ? { start, end } : null
}

export async function assetResponse(
  req: Request,
  asset: Brand['assets'][number],
  load: (key: string, range?: string, length?: number) => Promise<Uint8Array | ReadableStream<Uint8Array>>,
) {
  const { size, type, name, key } = asset
  const video = isVideo(asset)
  const inline = video || type.startsWith('image/')
  const headers = new Headers({
    'Content-Type': type,
    'Content-Disposition':
      (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(name),
    'Content-Length': String(size),
  })
  headers.set('Accept-Ranges', 'bytes')
  if (req.method === 'HEAD') return new Response(null, { headers })

  const range = req.headers.get('Range')
  let requestRange: string | undefined
  let length = size
  if (range && !req.headers.has('If-Range')) {
    const parsed = singleRange(range, size)
    if (!parsed) {
      headers.set('Content-Range', 'bytes */' + size)
      headers.set('Content-Length', '0')
      return new Response(null, { status: 416, headers })
    }
    const { start, end } = parsed
    length = end - start + 1
    requestRange = `bytes=${start}-${end}`
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
    headers.set('Content-Length', String(length))
  }
  const data = await load(key, requestRange, length)
  if (data instanceof Uint8Array) check(data.byteLength === length, 'Incomplete file in storage', 502)
  return new Response(data as BodyInit, { status: requestRange ? 206 : 200, headers })
}
