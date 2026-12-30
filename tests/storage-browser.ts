import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { origin, setup } from './cloudMcpFixture'
import { GiB } from '../src/domain/storage'

// The browser uses the built app and a local Convex fixture. No requests leave the test.
test('owners see storage in Data with steps for their host, and uploads pause when it is full', async (t) => {
  const { brandId, cookie, f } = await setup(t)
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL === 'chrome' ? 'chrome' : undefined,
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  page.setDefaultTimeout(6000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const usage: Record<string, unknown> = { used: 0, limit: 50 * GiB }
  const deployment: Record<string, unknown> = { edition: 'self-hosted' }
  let role = 'owner'
  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.startsWith('/api/')) {
      const res = await f.app.request(req.url(), {
        method: req.method(),
        headers: { ...req.headers(), cookie, origin },
        body: req.postData(),
      })
      if (res.ok && url.pathname === '/api/me')
        return route.fulfill({ json: { ...(await res.json()), deployment } })
      if (res.ok && url.pathname === '/api/brands/' + brandId) {
        const state = await res.json()
        state.actor.role = role
        state.contentUsage = role === 'owner' ? usage : undefined
        state.storageWarning = role === 'owner' ? undefined : 'near'
        return route.fulfill({ json: state })
      }
      return route.fulfill({
        status: res.status,
        headers: Object.fromEntries(res.headers),
        body: Buffer.from(await res.arrayBuffer()),
      })
    }
    return route.fulfill({ path: 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname) })
  })
  let visit = 0
  const open = (path: string) => page.goto(origin + '/?visit=' + ++visit + '#/' + brandId + '/' + path)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const data = page.locator('#settings-data')
  const files = page.getByRole('region', { name: 'Files', exact: true })
  const meter = data.getByRole('meter', { name: 'Brand storage' })
  const help = data.getByText('How to increase storage')
  const steps = data.locator('.storage-host ol')
  async function layouts(name: string) {
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), name + ' ' + width)
        if (process.env.BRAIN_SCREENSHOTS)
          await page.screenshot({ path: '.cache/storage-' + name + '-' + width + '-' + colorScheme + '.png' })
      }
    }
  }

  for (const [host, detail] of [
    ['docker', 'Docker objects volume'],
    ['render', 'brain-files service'],
    ['railway', 'files bucket in Railway'],
    ['s3', 'S3-compatible bucket'],
  ]) {
    usage.storageHost = host
    await open('settings/data')
    await expect(meter).toHaveAttribute('max', String(50 * GiB))
    await expect(data).toContainText('50 GB quota')
    await expect(steps).not.toBeVisible()
    await help.press('Enter')
    await expect(steps).toContainText(detail)
    await expect(steps).toContainText('BRAIN_STORAGE_GIB')
    await expect(steps).toContainText('above 50')
    if (host === 'docker') await layouts('docker')
  }
  await expect(button('Billing')).toHaveCount(0)
  usage.limit = 256 * GiB
  await open('settings/data')
  await expect(data).toContainText('up to 256 GB per brand')
  await expect(help).toHaveCount(0)

  deployment.candidate = true
  delete usage.storageHost
  Object.assign(usage, { limit: 25 * GiB, used: 19 * GiB, reserved: GiB - 1 })
  await open('files')
  await expect(files).toBeVisible()
  await expect(files.getByRole('status')).toHaveCount(0)
  usage.reserved = GiB
  await open('files')
  await expect(files.getByRole('status')).toContainText('nearly full')
  await expect(button('Upload file')).toBeEnabled()
  await button('Manage storage').press('Enter')
  await expect(page).toHaveURL(/\/settings\/data$/)
  await expect(meter).toHaveAttribute('value', String(20 * GiB))
  await expect(data).toContainText('1 GB in pending uploads')
  await help.press('Enter')
  await expect(steps).toContainText('bun run self-host:convex storage ' + brandId + ' TOTAL_GIB')
  await expect(steps).not.toContainText('BRAIN_STORAGE_GIB')

  usage.used = 24 * GiB
  await open('files')
  await expect(files.getByRole('status')).toContainText('Brand storage is full')
  await expect(button('Upload file')).toBeDisabled()
  await layouts('full')
  role = 'editor'
  await open('files')
  await expect(files.getByRole('status')).toContainText('Ask a brand owner')
  await expect(button('Manage storage')).toHaveCount(0)
  assert.deepEqual(errors, [])
})
