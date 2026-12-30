import test from 'node:test'
import assert from 'node:assert/strict'
import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { chromium, expect } from '@playwright/test'
import { establish } from '../src/cloud/auth'
import { empty } from '../src/domain/empty'
import type { Actor } from '../src/domain/types'
import { context, tools } from '../src/server/catalog'
import { fixture } from './cloudFixture'
import { call, fixtureClient } from './cloudMcpFixture'

// Model archived publications without an installed provider or network access.
function measuredBrand(owner: Actor) {
  const brand = empty('Cedar')
  const ctx = context(brand, owner, [owner])
  const day = (ago: number) => new Date(Date.parse(ctx.now) - ago * 86400000).toISOString().slice(0, 10)
  const past = { ...ctx, now: day(10) + 'T00:00:00.000Z' }
  for (const [audience, metric, count] of [
    ['Founders', 'bookings', 10],
    ['Readers', 'replies', 1],
  ] as const) {
    for (let i = 0; i < 3; i++) {
      const draft = tools.request_review.run(past, { title: audience, body: 'Book a visit ' + i })
      tools.decide_review.run(past, { id: draft.id, version: draft.version, decision: 'approved' })
      draft.social = { platform: 'linkedin' }
      tools.record_result.run(ctx, {
        reviewId: draft.id,
        reviewVersion: draft.version,
        channel: 'linkedin',
        audience,
        publicationId: audience + '-' + i,
        publishedAt: day(9),
        metric,
        count: count + i,
        denominator: 500,
        source: 'Report ' + i,
        windowStart: day(9),
        windowEnd: day(3),
        baselineCount: 6,
        baselineDenominator: 500,
        baselineStart: day(16),
        baselineEnd: day(10),
      })
    }
  }
  return brand
}

test(
  'Learning suggests a reviewable test and shows progress for assigned evidence',
  { timeout: 65000 },
  async (t) => {
    const web = new Hono()
    const server = serve({ fetch: web.fetch, port: 0, hostname: '127.0.0.1' })
    t.after(() => {
      server.close()
    })
    if (!server.listening) await new Promise((resolve) => server.once('listening', resolve))
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    const origin = 'http://127.0.0.1:' + addr.port
    const f = fixture(origin)
    t.after(f.restore)
    web.all('/api/*', (c) => f.app.fetch(c.req.raw))
    web.use('*', serveStatic({ root: 'dist' }))
    const person = await f.t.run(({ db }) =>
      db.insert('people', { name: 'Owner', email: 'owner@example.test' }),
    )
    const brand = measuredBrand({ id: person, kind: 'person', name: 'Owner', role: 'owner' })
    const brandId = brand.id
    await f.t.run(async ({ db }) => {
      await db.insert('brands', { key: brandId, name: brand.name, createdAt: brand.createdAt })
      await db.insert('brandParts', { brand: brandId, part: 0, json: JSON.stringify(brand) })
      await db.insert('memberships', { person, brand: brandId, role: 'owner' })
    })
    const cookie = (await establish(person)).split(';')[0]
    const [name, value] = cookie.split('=')
    const browser = await chromium.launch({
      channel: process.env.BROWSER_CHANNEL === 'chrome' ? 'chrome' : undefined,
    })
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    await page.context().addCookies([{ name, value, url: origin }])
    const url = origin + '/#/' + brandId + '/learning'
    await page.goto(url)
    const founders = page.locator('.learn-result').filter({ hasText: 'Founders' })
    const readers = page.locator('.learn-result').filter({ hasText: 'Readers' })
    await expect(founders.locator('.learn-hint')).toHaveText('Try a direct invitation to book')
    await expect(readers.locator('.learn-hint')).toHaveText('Test a question at the end')
    await founders.locator(':scope > summary').click()
    const form = founders.locator('.learn-suggestion')
    await expect(form).toBeVisible()
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 850 })
        await page.evaluate(async () => {
          await document.fonts.ready
        })
        assert.ok(
          await page.evaluate(() => document.body.scrollWidth <= innerWidth),
          colorScheme + ' ' + width,
        )
        if (process.env.BRAIN_SCREENSHOTS)
          await page.screenshot({
            path: '.cache/learning-' + width + '-' + colorScheme + '.png',
            fullPage: true,
            animations: 'disabled',
          })
      }
    }
    await form.getByRole('button', { name: 'Edit' }).click()
    await form.getByLabel('Title').fill('Discard me')
    await form.getByRole('button', { name: 'Cancel' }).click()
    await expect(form).toContainText('Try a direct invitation to book')
    await form.getByRole('button', { name: 'Send for review' }).click()
    await expect(page.getByText('Applies to LinkedIn')).toBeVisible()
    await expect(page.getByText(/All 3 publications were above baseline for bookings/).first()).toBeVisible()
    await page.getByText('View measurements (3)').click()
    await expect(page.locator('.learn-data button:visible')).toHaveCount(3)
    await page.goto(url)
    await expect(founders.locator('.learn-hint')).toHaveText('Awaiting review')
    await expect(form).toHaveCount(0)

    async function post(path: string, body: unknown) {
      const response = await f.app.request(origin + '/api/' + path, {
        method: 'POST',
        headers: { origin, cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      assert.equal(response.status, 200, path)
      return response.json()
    }
    const agent = await post('agents', { name: 'Writer', brandIds: [brandId], independent: true })
    await post('tools/configure_learning', {
      brandId,
      requestId: crypto.randomUUID(),
      mode: 'suggest',
      version: 0,
      agentId: agent.id,
      results: true,
      corrections: true,
      includeCurrent: true,
    })
    await page.reload()
    await expect(readers.locator('.learn-hint')).toHaveText('Queued for Writer')
    await readers.locator(':scope > summary').click()
    await expect(readers.locator('.learn-progress')).toBeVisible()
    await expect(readers.locator('form')).toHaveCount(0)
    const client = await fixtureClient(t, f, origin, agent.token, true)
    const queue = await call(client, 'list_learning_tasks', { brandId })
    assert.equal(queue.pending, 1)
    await call(client, 'claim_learning_task', {
      brandId,
      version: queue.version,
      id: queue.tasks[0].id,
      requestId: crypto.randomUUID(),
    })
    await page.reload()
    await expect(readers.locator('.learn-hint')).toHaveText('Writer is checking this')
    await expect(founders.locator('.learn-hint')).toHaveText('Awaiting review')
  },
)
