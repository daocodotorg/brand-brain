import { Upload } from '@aws-sdk/lib-storage'
import { Readable } from 'node:stream'
import {
  S3Client,
  GetObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3'
const Bucket = process.env.S3_BUCKET!
const client = new S3Client({
  region: process.env.S3_REGION || 'us-east-1',
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID!,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
  },
})
export async function initStorage() {
  try {
    await client.send(new HeadBucketCommand({ Bucket }))
  } catch (e: any) {
    if (e.$metadata?.httpStatusCode !== 404) throw e
    try {
      await client.send(new CreateBucketCommand({ Bucket }))
    } catch (creation: any) {
      // Another instance may have created our bucket after the initial check.
      if (creation.name !== 'BucketAlreadyOwnedByYou') throw creation
      await client.send(new HeadBucketCommand({ Bucket }))
    }
  }
}
export const remove = async (Key: string) => {
  await client.send(new DeleteObjectCommand({ Bucket, Key }))
}
export async function putStream(Key: string, stream: ReadableStream<Uint8Array>, maxBytes = 0) {
  // Large recovery archives must fit within S3's 10,000 multipart parts.
  const partSize = Math.max(8 * 1024 ** 2, Math.ceil(maxBytes / 10_000))
  let size = 0
  const counted = stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.length
        controller.enqueue(chunk)
      },
    }),
  )
  const Body = Readable.fromWeb(counted as import('node:stream/web').ReadableStream<Uint8Array>)
  try {
    await new Upload({ client, params: { Bucket, Key, Body }, queueSize: 2, partSize }).done()
    return size
  } finally {
    Body.destroy()
  }
}

export async function readStream(Key: string, Range?: string, expectedSize?: number) {
  const result = await client.send(new GetObjectCommand({ Bucket, Key, Range }))
  const body = result.Body!.transformToWebStream()
  if (expectedSize !== undefined && result.ContentLength !== expectedSize) {
    await body.cancel()
    throw Object.assign(new Error('Incomplete file in storage'), { status: 502 })
  }
  return body
}
