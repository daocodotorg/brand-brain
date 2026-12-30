import Busboy from '@fastify/busboy'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm, open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { check, str } from '../domain/types'
import { assetCheck } from './assetCheck'
import { MiB, includedStorage, maxAssetBytes, uploadTooLarge } from '../domain/storage'

// Keep the ZIP seekable without holding the whole upload in memory. Archive
// paths are never used for local filenames. Remove staging on every exit.
async function stage<T>(run: (path: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'brain-'))
  try {
    return await run(join(dir, 'copy.zip'))
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
async function withFile<T>(path: string, run: (file: FileHandle) => Promise<T>) {
  const file = await open(path, 'r')
  try {
    return await run(file)
  } finally {
    await file.close()
  }
}
function boundedStream(body: ReadableStream<Uint8Array>, limit: number, message = 'Archive too large.') {
  let size = 0
  return Readable.fromWeb(body as import('node:stream/web').ReadableStream<Uint8Array>).compose(
    new Transform({
      transform(chunk, _encoding, next) {
        size += chunk.length
        next(size > limit ? Object.assign(Error(message), { status: 413 }) : null, chunk)
      },
    }),
  )
}
export async function withRecovery<T>(
  body: ReadableStream<Uint8Array>,
  run: (file: FileHandle) => Promise<T>,
  capacity = includedStorage,
) {
  return stage(async (path) => {
    await pipeline(boundedStream(body, capacity + 128 * MiB), createWriteStream(path, { mode: 0o600 }))
    return withFile(path, run)
  })
}
// Apply both a request bound (including multipart overhead) and an exact
// file bound, even when the client sends no Content-Length.
async function receiveForm<T>(
  request: Request,
  limit: number,
  tooLarge: string,
  receive: (stream: Readable, filename: string, mime: string) => Promise<T>,
) {
  const type = request.headers.get('content-type')
  const body = request.body
  check(body && type?.startsWith('multipart/form-data;') && type.includes('boundary='), 'Choose a file.')
  const maxSize = limit + MiB
  check(Number(request.headers.get('content-length')) <= maxSize, tooLarge, 413)
  const fields = new Map<string, string>()
  const form = new Busboy({
    headers: { 'content-type': type! },
    preservePath: true,
    limits: { fields: 8, fieldSize: 4096, files: 1, fileSize: limit, headerPairs: 32 },
  })
  let current: Readable | undefined
  let write: Promise<void> | undefined
  let file: T | undefined
  let failure: unknown
  let invalid = false
  const reject = () => {
    invalid = true
  }
  form.on('filesLimit', reject).on('fieldsLimit', reject)
  form.on('field', (name, value, shortKey, shortValue) => {
    if (shortKey || shortValue || fields.has(name)) invalid = true
    fields.set(name, value)
  })
  form.on('file', (name, stream, filename, _encoding, mime) => {
    current = stream
    if (name !== 'file') invalid = true
    stream.on('limit', () => {
      const error = Object.assign(Error(tooLarge), { status: 413 })
      failure = error
      form.destroy(error)
    })
    write = receive(stream, filename, mime)
      .then((value) => {
        file = value
      })
      .catch((err) => {
        failure ??= err
        form.destroy(err)
      })
  })
  try {
    await pipeline(boundedStream(body, maxSize, tooLarge), form)
  } catch (e: any) {
    current?.destroy()
    if (failure) throw failure
    if (e.status === 413) throw e
    check(false, 'Unable to read the upload.')
  } finally {
    await write
  }
  if (failure) throw failure
  check(!invalid, 'Invalid upload. Choose one file.')
  return { fields, file }
}

export async function receiveAsset(
  request: Request,
  remaining: number,
  quotaMessage: string,
  store: (stream: ReadableStream<Uint8Array>) => Promise<number>,
  mediaKind?: 'image' | 'video',
) {
  const limit = Math.min(maxAssetBytes, remaining)
  check(limit > 0, quotaMessage, 413)
  const { file, fields } = await receiveForm(
    request,
    limit,
    limit < maxAssetBytes ? quotaMessage : uploadTooLarge,
    async (stream, filename, type) => {
      const name = str(filename, 'filename', 200)
      check(!/[\\/\x00-\x1f]/.test(name), 'Invalid filename')
      const inspect = assetCheck(type, mediaKind && { kind: mediaKind, name })
      const source = Readable.toWeb(stream, {
        strategy: new ByteLengthQueuingStrategy({ highWaterMark: 256 * 1024 }),
      }) as ReadableStream<Uint8Array>
      const size = await store(
        source.pipeThrough(
          new TransformStream({
            transform(chunk, controller) {
              inspect.write(chunk)
              controller.enqueue(chunk)
            },
            flush() {
              inspect.finish()
            },
          }),
        ),
      )
      return { name, size, type }
    },
  )
  check(file, 'Choose a file.')
  check(!mediaKind || !fields.size, 'Send only the requested file.')
  return file
}

export async function withImport<T>(
  request: Request,
  run: (fields: Map<string, string>, file?: FileHandle) => Promise<T>,
  capacity = includedStorage,
) {
  return stage(async (path) => {
    const { fields, file } = await receiveForm(
      request,
      capacity + 128 * MiB,
      'Archive too large.',
      async (stream) => {
        await pipeline(stream, createWriteStream(path, { mode: 0o600 }))
        return path
      },
    )
    return file ? withFile(file, (handle) => run(fields, handle)) : run(fields)
  })
}
