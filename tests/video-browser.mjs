import assert from 'node:assert/strict'
import { expect } from '@playwright/test'

const name = 'Spring-teaser.webm'
const width = 160
const height = 90
const button = (page, label) => page.getByRole('button', { name: label, exact: true })

// Record in the test browser so CI needs neither a binary fixture nor ffmpeg.
export async function recordClip(page) {
  const encoded = await page.evaluate(
    async ({ width, height }) => {
      const mimeType = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9'].find((type) =>
        MediaRecorder.isTypeSupported(type),
      )
      if (!mimeType) throw new Error('This browser cannot record WebM')
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      let frame = 0
      const draw = () => {
        context.fillStyle = '#d02020'
        context.fillRect(0, 0, width, height)
        // Keep the frames changing; the center stays red for the playback check.
        context.fillStyle = '#ffffff'
        context.fillRect((frame++ * 4) % width, 0, 12, 12)
      }
      draw()
      const stream = canvas.captureStream(20)
      const recorder = new MediaRecorder(stream, { mimeType })
      const chunks = []
      recorder.ondataavailable = ({ data }) => chunks.push(data)
      const stopped = new Promise((resolve, reject) => {
        recorder.onstop = resolve
        recorder.onerror = () => reject(new Error('Could not record the test clip'))
      })
      const timer = setInterval(draw, 50)
      try {
        recorder.start()
        await new Promise((resolve) => setTimeout(resolve, 1200))
        recorder.stop()
        await stopped
      } finally {
        clearInterval(timer)
        stream.getTracks().forEach((track) => track.stop())
      }
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer())
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      return btoa(binary)
    },
    { width, height },
  )
  const clip = Buffer.from(encoded, 'base64')
  assert.ok(clip.length > 500, 'The recorded clip is empty')
  return clip
}

// Fetch inside the page to use the signed-in browser session.
async function request(page, url, options = {}) {
  const result = await page.evaluate(
    async ({ url, options }) => {
      const response = await fetch(url, options)
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Array.from(new Uint8Array(await response.arrayBuffer())),
      }
    },
    { url, options },
  )
  return { ...result, body: Buffer.from(result.body) }
}

async function checkDelivery(page, url, clip) {
  const size = clip.length
  const head = await request(page, url, { method: 'HEAD' })
  const full = await request(page, url)
  for (const response of [head, full]) {
    assert.equal(response.status, 200)
    assert.equal(response.headers['content-type'], 'video/webm')
    assert.equal(response.headers['content-length'], String(size))
    assert.equal(response.headers['accept-ranges'], 'bytes')
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.match(response.headers['content-disposition'], /^inline;/)
  }
  assert.equal(head.body.length, 0)
  assert.ok(full.body.equals(clip), 'The served video differs from the upload')

  for (const [range, start, end] of [
    ['bytes=0-99', 0, 99],
    ['bytes=100-', 100, size - 1],
    ['bytes=-64', size - 64, size - 1],
  ]) {
    const part = await request(page, url, { headers: { Range: range } })
    assert.equal(part.status, 206, range)
    assert.equal(part.headers['content-range'], `bytes ${start}-${end}/${size}`)
    assert.equal(part.headers['content-length'], String(end - start + 1))
    assert.ok(part.body.equals(clip.subarray(start, end + 1)), range + ' returned the wrong bytes')
  }
  const outside = await request(page, url, { headers: { Range: `bytes=${size}-` } })
  assert.equal(outside.status, 416)
  assert.equal(outside.headers['content-range'], 'bytes */' + size)

  // Node's fetch has no browser cookies. Every way of reading the file must be denied.
  for (const options of [{}, { method: 'HEAD' }, { headers: { Range: 'bytes=0-99' } }]) {
    const denied = await fetch(url, { ...options, redirect: 'error' })
    assert.equal(denied.status, 401, 'A signed-out request reached a private video')
    assert.ok(!Buffer.from(await denied.arrayBuffer()).includes(clip.subarray(0, 32)))
  }
}

export async function play(dialog) {
  const player = dialog.locator('video[aria-label]')
  await expect(player).toBeVisible()
  await expect(player).toHaveJSProperty('playsInline', true)
  await expect(player).toHaveJSProperty('videoWidth', width)
  await expect(player).toHaveJSProperty('videoHeight', height)
  await player.evaluate((video) => video.play())
  await expect.poll(() => player.evaluate((video) => video.currentTime)).toBeGreaterThan(0.2)
  const [red, green, blue] = await player.evaluate((video) => {
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const context = canvas.getContext('2d')
    context.drawImage(video, 0, 0)
    return [...context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data]
  })
  assert.ok(red > 150 && green < 90 && blue < 90, 'The player did not show the recorded frames')
  await expect(player).toHaveJSProperty('error', null)
}

// Expects an owner on Book, with mark.png already in Files.
// Leaves the uploaded clip in Files and returns to Brand book.
export async function videoLibrary(page) {
  await button(page, 'Files').click()
  const files = page.getByRole('region', { name: 'Files', exact: true })
  const video = button(files, 'Preview ' + name)
  const image = button(files, 'Preview mark.png')
  await expect(image).toBeVisible()
  await expect(video).toHaveCount(0)

  const clip = await recordClip(page)
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(files, 'Upload file').click()])
  const [upload, media] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST' && /\/assets$/.test(response.url()),
    ),
    page.waitForResponse((response) => response.request().resourceType() === 'media'),
    picker.setFiles({ name, mimeType: 'video/webm', buffer: clip }),
  ])
  assert.equal(upload.status(), 200)
  // The app leaves the upload response unread, so waiting for its body can hang.
  const url = media.url()
  assert.ok(url.startsWith(upload.url() + '/'), 'The preview did not load from the private asset route')
  assert.equal(media.status(), 206)
  await expect(video).toBeVisible()
  await expect(video.locator('video')).toHaveJSProperty('videoWidth', width)

  const filters = files.getByRole('group', { name: 'Filter files' })
  await button(filters, 'Videos').click()
  await expect(button(filters, 'Videos')).toHaveAttribute('aria-pressed', 'true')
  await expect(video).toBeVisible()
  await expect(files.locator('.library-card')).toHaveCount(1)
  await button(filters, 'Images').click()
  await expect(image).toBeVisible()
  await expect(video).toHaveCount(0)
  await button(filters, 'All').click()
  await expect(image).toBeVisible()
  await expect(video).toBeVisible()

  await checkDelivery(page, url, clip)

  // The two uploaded images are separate files. A preview stays on the one we opened.
  await image.click()
  const preview = page.getByRole('dialog', { name: 'mark.png', exact: true })
  await expect(preview).toBeVisible()
  await expect(preview.getByRole('button')).toHaveCount(1)
  await expect(preview.getByText(/\d+ of \d+/)).toHaveCount(0)
  await page.keyboard.press('ArrowRight')
  await expect(preview.getByRole('link', { name: 'Download mark.png' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)

  await video.click()
  const dialog = page.getByRole('dialog', { name, exact: true })
  await expect(dialog.locator('video')).toHaveJSProperty('controls', true)
  await play(dialog)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('link', { name: 'Download ' + name, exact: true }).click(),
  ])
  assert.equal(download.suggestedFilename(), name)
  const saved = Buffer.concat(await (await download.createReadStream()).toArray())
  assert.ok(saved.equals(clip), 'The downloaded video differs from the upload')
  await button(dialog, 'Close preview').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await button(page, 'Book').click()
  await expect(button(page, 'Book')).toHaveAttribute('aria-current', 'page')
  await expect(button(page, 'Edit identity')).toBeVisible()
}
