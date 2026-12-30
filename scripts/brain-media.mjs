import { constants, open, unlink } from 'node:fs/promises'
import { basename, extname } from 'node:path'

// Keep the standalone Node/Bun client in sync with src/cloud/mediaRules.ts.
const MiB = 1024 ** 2
const partSize = 2 * MiB
const types = {
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

// Never allow a reference, work ID or server-provided upload ID to select a URL or route.
function id(value) {
  if (typeof value !== 'string' || !/^[\w-]+$/.test(value)) throw Error('Invalid media ID')
  return value
}

// Catch a mislabeled local file before sending any bytes. Brain validates the container.
function matchesType(type, bytes) {
  const head = bytes.toString('latin1', 0, 12)
  if (type === 'image/png') return head.startsWith('\x89PNG\r\n\x1a\n')
  if (type === 'image/jpeg') return head.startsWith('\xff\xd8\xff')
  if (type === 'image/webp') return head.startsWith('RIFF') && head.endsWith('WEBP')
  if (type === 'video/mp4') return head.slice(4, 8) === 'ftyp'
  return type === 'video/webm' && head.startsWith('\x1a\x45\xdf\xa3')
}

async function withOutput(path, run) {
  const name = basename(path)
  const type = types[extname(name).toLowerCase()]
  if (!type) throw Error('Choose a PNG, JPEG, WebP, MP4 or WebM file')
  if (name.length > 200 || /[\\/\p{Cc}\p{Cs}]/u.test(name)) throw Error('Invalid filename')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    const { size, mtimeMs } = info
    if (!info.isFile() || !size || size > 1024 * MiB) throw Error('Choose a nonempty file up to 1 GiB')
    // Pin the original descriptor and bound reads even if the renderer keeps writing.
    async function read(offset, limit) {
      const buffer = Buffer.alloc(Math.min(limit, size - offset))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      const current = await file.stat()
      if (bytesRead !== buffer.length || current.size !== size || current.mtimeMs !== mtimeMs)
        throw Error('File changed while reading. Finish rendering first.')
      return buffer
    }
    if (!matchesType(type, await read(0, 12))) throw Error('Media header does not match the file extension')
    return await run({ name, type, size, read })
  } finally {
    await file.close()
  }
}

// Native uploads are a single multipart request. Stream the envelope as well
// as the file, without constructing a large in-memory File or reopening a path.
function multipart({ name, type, size, read }) {
  const boundary = 'brain-' + crypto.randomUUID()
  const header = Buffer.from(
    '--' +
      boundary +
      '\r\nContent-Disposition: form-data; name="file"; filename="' +
      name.replaceAll('"', '%22') +
      '"\r\nContent-Type: ' +
      type +
      '\r\n\r\n',
  )
  const end = Buffer.from('\r\n--' + boundary + '--\r\n')
  let offset = 0
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(header)
    },
    async pull(controller) {
      const chunk = await read(offset, partSize)
      controller.enqueue(chunk)
      offset += chunk.length
      if (offset === size) {
        controller.enqueue(end)
        controller.close()
      }
    },
  })
  return {
    body,
    type: 'multipart/form-data; boundary=' + boundary,
    length: header.length + size + end.length,
  }
}

async function saveReference(response, path) {
  const type = response.headers.get('content-type')?.split(';')[0]
  if (response.status !== 200 || !response.body || !Object.values(types).includes(type))
    throw Error('Expected an image or video reference')
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(response.body)
    const { size } = await file.stat()
    const expected = response.headers.get('content-length')
    if (!size || (expected !== null && size !== Number(expected))) throw Error('Incomplete reference')
    return { size }
  } catch {
    await unlink(path).catch(() => {})
    throw Error('Could not save the complete media reference')
  } finally {
    await file.close()
  }
}

export async function agentMedia(url, token, request, [brandId, workId, version, source, destination]) {
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw Error('Use an HTTPS BRAIN_URL for remote media transfers')
  if (!/^[1-9]\d*$/.test(version) || !Number.isSafeInteger(Number(version)))
    throw Error('Use the exact positive integer version from list_media_requests')
  const assets = '/api/brands/' + id(brandId) + '/assets'
  const headers = {
    Authorization: 'Bearer ' + token,
    'x-daoco-media-request': id(workId),
    'x-daoco-media-version': version,
  }
  async function send(path, method = 'GET', body, type, length) {
    let response
    try {
      response = await request(new URL(path, url), {
        method,
        headers: {
          ...headers,
          ...(type && { 'Content-Type': type }),
          ...(length && { 'Content-Length': String(length) }),
        },
        body,
        ...(length && { duplex: 'half' }),
        redirect: 'error',
        signal: AbortSignal.timeout(length || destination ? 4 * 60 * 60_000 : 60_000),
      })
    } catch {
      throw Error('Media transfer failed. Check the Brain origin and connection.')
    }
    if (!response.ok) {
      const hint = response.status === 409 ? ' Refresh list_media_requests before continuing.' : ''
      throw Object.assign(Error('Media transfer failed (HTTP ' + response.status + ').' + hint), {
        status: response.status,
      })
    }
    return response
  }
  if (destination) return saveReference(await send(assets + '/' + id(source)), destination)

  async function json(...args) {
    const response = await send(...args)
    return response.json().catch(() => {
      throw Error('Expected JSON from Brain')
    })
  }
  return withOutput(source, async (file) => {
    const { name, type, size, read } = file
    const receipt = (asset) => ({ id: id(asset?.id), name, type, size })
    if (size <= 4 * MiB || (await json('/api/status')).candidate !== true) {
      const form = multipart(file)
      return receipt(await json(assets, 'POST', form.body, form.type, form.length))
    }

    const uploads = assets + '/uploads'
    const info = JSON.stringify({ name, type, size })
    const { uploadId } = await json(uploads, 'POST', info, 'application/json')
    const upload = uploads + '/' + id(uploadId)
    try {
      for (let offset = 0; offset < size; offset += partSize) {
        const path = upload + '/' + offset / partSize
        const part = await read(offset, partSize)
        const post = () => json(path, 'POST', part, 'application/octet-stream')
        if (offset + part.length < size) {
          await post()
          continue
        }
        // As in uploadPostMedia, only the final part has a replayable completion receipt.
        try {
          return receipt(await post())
        } catch (error) {
          if (error.status && error.status < 500) throw error
          return receipt(await post())
        }
      }
    } catch (error) {
      const settled = await json(upload, 'DELETE').catch(() => undefined)
      if (settled?.asset) return receipt(settled.asset)
      throw error
    }
  })
}
