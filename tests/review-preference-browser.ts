import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { expect, type Browser, type Page } from '@playwright/test'
import { cookieName, establish } from '../src/cloud/auth'
import { empty } from '../src/domain/empty'
import type { fixture } from './cloudFixture'
import { call, fixtureClient } from './cloudMcpFixture'

export async function exerciseReviewPreference(
  t: TestContext,
  browser: Browser,
  origin: string,
  f: ReturnType<typeof fixture>,
) {
  const brand = empty('Orchard Studio')
  const { owner, other } = await f.t.run(async ({ db }) => {
    async function addOwner(name: string) {
      const person = await db.insert('people', { name })
      await db.insert('memberships', { brand: brand.id, person, role: 'owner' })
      return person
    }
    await db.insert('brands', { key: brand.id, name: brand.name, createdAt: brand.createdAt })
    await db.insert('brandParts', { brand: brand.id, part: 0, json: JSON.stringify(brand) })
    return { owner: await addOwner('Robin'), other: await addOwner('Alex') }
  })
  const settings = origin + '/#/' + brand.id + '/settings/reviews'
  const personal = settings + '?change=personal&to=require&version=0&owner=' + owner
  const book = settings + '?change=book&to=notify&version=0&owner=' + owner
  const errors: string[] = []
  const writes: string[] = []
  async function open(person: string) {
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    t.after(() => page.close())
    page.setDefaultTimeout(5000)
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/tools/set_')) writes.push(path)
    })
    const value = (await establish(person)).split(';')[0].slice(cookieName.length + 1)
    await page.context().addCookies([{ name: cookieName, value, url: origin }])
    return page
  }
  async function blocked(page: Page, url: string) {
    await page.goto(url)
    const panel = page.locator('#settings-reviews')
    await expect(panel.getByRole('alert')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Save change' })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Back to review settings' }).click()
    await expect(page).toHaveURL(settings)
  }

  // Even another owner with permission to edit both settings cannot use these links.
  const otherPage = await open(other)
  await blocked(otherPage, personal)
  await blocked(otherPage, book)
  const page = await open(owner)
  const panel = page.locator('#settings-reviews')
  const save = panel.getByRole('button', { name: 'Save change' })
  const preference = panel.getByLabel('My agent requests')
  const rule = panel.getByLabel('Agent edits to the Book')
  await page.goto(personal)
  await expect(panel).toContainText(brand.name)
  await expect(panel.getByRole('heading')).toHaveText('My agent requests')
  await expect(panel).toContainText(/Current\s*Let the agent decide\s*Proposed\s*Require review/)
  await expect(panel).toContainText('Book and module rules')
  await expect(panel.getByRole('combobox')).toHaveCount(0)
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 844 })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
      if (process.env.BRAIN_SCREENSHOTS)
        await page.screenshot({ path: '.cache/review-change-' + width + '-' + colorScheme + '.png' })
    }
  }
  await panel.getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(settings)
  await expect(preference).toHaveValue('default')
  await blocked(page, book.replace('to=notify', 'to=invalid'))
  assert.deepEqual(writes, [])

  await page.goto(personal)
  await save.click()
  await expect(page).toHaveURL(settings)
  await expect(preference).toHaveValue('require')
  await blocked(page, personal)
  await page.goto(book)
  await expect(panel.getByRole('heading')).toHaveText('Agent edits to the Book')
  await expect(panel).toContainText(/Current\s*Ask first\s*Proposed\s*Notify after saving/)
  assert.deepEqual(writes, ['/api/tools/set_personal_review'])
  await save.click()
  await expect(page).toHaveURL(settings)
  await blocked(page, book.replace('to=notify', 'to=activity'))
  await page.reload()
  await expect(rule).toHaveValue('notify')
  await expect(preference).toHaveValue('require')
  assert.deepEqual(writes, ['/api/tools/set_personal_review', '/api/tools/set_review_policy'])
  const mode = panel.getByRole('switch', { name: 'YOLO mode' })
  await expect(mode).not.toBeChecked()
  const yolo = settings + '?change=yolo&to=on&version=0&owner=' + owner
  await blocked(otherPage, yolo)
  await page.goto(yolo)
  await expect(panel).toContainText(/Current\s*Off\s*Proposed\s*On/)
  await expect(panel).toContainText('publish or schedule requested posts')
  await save.click()
  await expect(mode).toBeChecked()
  await expect(rule).toBeHidden()
  await page.reload()
  await expect(mode).toBeChecked()
  await mode.click()
  await expect(mode).not.toBeChecked()
  await expect(rule).toHaveValue('notify')
  await expect(preference).toHaveValue('require')
  await blocked(page, yolo)
  for (const width of [320, 1280])
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme })
      await expect(mode).toBeVisible()
      if (process.env.BRAIN_SCREENSHOTS)
        await page.screenshot({ path: '.cache/mode-' + width + '-' + colorScheme + '.png' })
      const { inner, outer } = await panel.evaluate((el) => ({
        inner: el.scrollWidth - el.clientWidth,
        outer: document.body.scrollWidth - innerWidth,
      }))
      assert.ok(inner <= 1 && outer <= 0, JSON.stringify({ inner, outer, width, colorScheme }))
    }
  // Use exactly the links an MCP client would hand to the owner. Re-read
  // through the same connection before and after each browser confirmation.
  const brandId = brand.id
  const post = async (path: string, data: object) => {
    const response = await page.request.post(origin + '/api/' + path, { headers: { origin }, data })
    assert.ok(response.ok(), path)
    return response.json()
  }
  const { token } = await post('agents', { name: 'Writer', brandIds: [brandId], independent: true })
  const sdk = await fixtureClient(t, f, origin, token)
  const read = () => call(sdk, 'get_review_settings', { brandId })
  const propose = async (args: object) => {
    const change = await call(sdk, 'call_tool', { brandId, name: 'prepare_review_settings', arguments: args })
    assert.equal(change.applied, false)
    await blocked(otherPage, change.confirmationUrl)
    await page.goto(change.confirmationUrl)
    await expect(save).toBeVisible()
    await expect(panel.locator('strong')).toHaveText(change.after)
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        assert.ok(
          await panel.evaluate(
            (el) => el.scrollWidth <= el.clientWidth + 1 && document.body.scrollWidth <= innerWidth,
          ),
        )
      }
    }
  }
  const reason = 'Verify availability & price before sharing. ' + 'x'.repeat(170)
  await propose({ change: 'personal', to: 'require', reason })
  assert.equal((await read()).personalReason, undefined)
  await save.click()
  await expect(page).toHaveURL(settings)
  assert.equal((await read()).personalReason, reason)
  assert.equal((await read()).approvalCounts.eligible, 2)
  await propose({ change: 'approvals', to: '2' })
  assert.equal((await read()).approvals, 'one')
  await save.click()
  await expect(page).toHaveURL(settings)
  assert.equal((await read()).approvals, 2)
  const { id } = await post('tools/save_record', {
    brandId,
    requestId: crypto.randomUUID(),
    section: 'goals',
    title: 'Launch date',
    body: 'Monday',
  })
  await page.reload()
  const record = () => call(sdk, 'get_record', { brandId, id })
  await propose({ change: 'lock', to: 'on', recordId: id })
  await expect(panel.getByRole('heading')).toContainText('Launch date')
  assert.equal((await record()).locked, false)
  await save.click()
  await expect(page).toHaveURL(settings)
  assert.equal((await record()).locked, true)
  assert.deepEqual(errors, [])
}
