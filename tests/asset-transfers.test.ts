import assert from 'node:assert/strict'
import { test } from 'node:test'
import { maxAssetBytes, MiB } from '../src/domain/storage'
import { receiveAsset } from '../src/server/transfers'
import { assetResponse } from '../src/server/assets'

function upload(content: string, type = 'text/plain', name = 'Café.txt') {
  const form = new FormData()
  form.append('file', new File([content], name, { type }))
  return new Request('http://localhost/assets', { method: 'POST', body: form })
}

async function drain(stream: ReadableStream<Uint8Array>) {
  let size = 0
  await stream.pipeTo(
    new WritableStream({
      write(chunk) {
        size += chunk.length
      },
    }),
  )
  return size
}

test('multipart file sizes exclude form overhead and respect remaining storage without a content length', async () => {
  const req = upload('hello')
  assert.equal(req.headers.get('content-length'), null)
  assert.deepEqual(await receiveAsset(req, 5, 'Quota reached', drain), {
    name: 'Café.txt',
    type: 'text/plain',
    size: 5,
  })
  await assert.rejects(receiveAsset(upload('extra!'), 5, 'Quota reached', drain), {
    status: 413,
    message: 'Quota reached',
  })
  await assert.rejects(receiveAsset(upload('hello'), 0, 'Quota reached', drain), { status: 413 })
  const oversized = upload('hello')
  oversized.headers.set('content-length', String(maxAssetBytes + MiB + 1))
  await assert.rejects(receiveAsset(oversized, maxAssetBytes, '', drain), { status: 413, message: /1 GB/ })
  assert.equal(oversized.bodyUsed, false)
})

test('streamed multipart rejects empty, unsafe and malformed uploads', async () => {
  const receive = (request: Request) => receiveAsset(request, maxAssetBytes, '', drain)
  await assert.rejects(receive(upload('')), /empty/)
  await assert.rejects(receive(upload('abc', 'video/mp4')), /video header/)
  await assert.rejects(receive(upload('abc', 'font/ttf')), /font header/)
  await assert.rejects(receive(upload('abc', 'text/html')), /Unsupported file type/)
  await assert.rejects(receive(upload('abc', 'text/plain', '../file')), /filename/)
  const body = new FormData()
  body.append('file', new File(['a'], 'a.txt', { type: 'text/plain' }))
  body.append('file', new File(['b'], 'b.txt', { type: 'text/plain' }))
  await assert.rejects(receive(new Request('http://localhost/assets', { method: 'POST', body })), /one file/)
})

test('large document previews and resumed downloads request just the selected bytes', async () => {
  const request = new Request('http://localhost/file', { headers: { Range: 'bytes=0-3' } })
  const asset = { key: 'x/doc', id: 'doc', name: 'notes.txt', type: 'text/plain', size: maxAssetBytes }
  const response = await assetResponse(request, asset, async (key, range, expected) => {
    assert.equal(key, asset.key)
    assert.equal(range, 'bytes=0-3')
    assert.equal(expected, 4)
    return new Response('text').body!
  })
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('Content-Range'), 'bytes 0-3/' + maxAssetBytes)
  assert.equal(await response.text(), 'text')
})
