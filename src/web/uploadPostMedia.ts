import { checkMedia, mediaPartSize, singleUploadLimit } from '../cloud/mediaRules'
import { api } from './api'

export async function uploadPostMedia(
  brandId: string,
  file: File,
  preview: boolean,
  progress: (percent: number, final: boolean) => void,
  library = false,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (preview) checkMedia(file)
  const path = 'brands/' + encodeURIComponent(brandId) + '/assets'
  const headers = preview && library ? { 'x-daoco-library': '1' } : undefined
  const send = (url: string, body: unknown) => api(url, body, 'POST', headers)
  if (!preview || file.size <= singleUploadLimit) {
    const form = new FormData()
    form.append('file', file)
    return send(path, form)
  }

  const { name, type, size } = file
  // Even if canceled during setup, obtain the ID so we can release the reservation.
  const { uploadId } = await send(path + '/uploads', { name, type, size })
  const upload = path + '/uploads/' + encodeURIComponent(uploadId)
  try {
    for (let offset = 0; offset < size; offset += mediaPartSize) {
      signal?.throwIfAborted()
      const part = file.slice(offset, offset + mediaPartSize, 'application/octet-stream')
      const final = offset + part.size === size
      progress(Math.floor((offset / size) * 100), final)
      const url = upload + '/' + offset / mediaPartSize
      if (final) {
        // Retry the same upload ID and bytes once. The server records the
        // result atomically with the asset, even if its response never arrives.
        try {
          return await send(url, part)
        } catch (error) {
          const status = (error as { status?: number }).status
          if (status && status < 500) throw error
          return await send(url, part)
        }
      }
      await send(url, part)
    }
  } catch (error) {
    // Expiry also reclaims reservations if this request can't reach the server.
    const settled = await api(upload, undefined, 'DELETE', headers).catch(() => {})
    if (settled?.asset) return settled.asset
    throw error
  }
}
