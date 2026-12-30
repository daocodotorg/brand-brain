import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { origin, setup } from './cloudMcpFixture'

// The browser uses the built app and a local Convex fixture. No requests leave the test.
test('save a run, follow a chat draft link, and teach a wording check in Learning', async (t) => {
  const { human, brandId, cookie, f, state } = await setup(t)
  const task = await human('create_work', { title: 'Prepare a launch', description: 'Private draft notes.' })
  const claim = await human('claim_work', { id: task.id, version: task.version })
  await human('update_work', {
    id: task.id,
    version: claim.version,
    generation: claim.generation,
    action: 'complete',
    output: 'Private launch copy.',
  })
  await human('send_message', { workId: task.id, body: 'Check availability before drafting.' })
  await human('send_message', { workId: task.id, body: 'One-off launch details.' })
  const chat = await human('draft_playbook', {
    source: 'conversation',
    title: 'Compare last week',
    kind: 'skill',
    summary: 'Weekly review',
    body: 'Use the current reporting window.',
  })
  const review = await human('request_review', {
    title: 'Landing page',
    body: 'An elevated coffee experience.',
  })
  await human('decide_review', {
    id: review.id,
    version: review.version,
    decision: 'changes_requested',
    comment: 'Use tasting notes.',
  })
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL === 'chrome' ? 'chrome' : undefined,
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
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
      return route.fulfill({
        status: res.status,
        headers: Object.fromEntries(res.headers),
        body: Buffer.from(await res.arrayBuffer()),
      })
    }
    return route.fulfill({ path: 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname) })
  })
  const url = origin + '/#/' + brandId + '/'
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  async function layouts() {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 812 })
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(width)
      }
    }
  }
  await page.goto(url + 'activity/runs/' + task.id)
  await button('Save as Playbook').click({ timeout: 8000 })
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(task.title)
  await page.getByText('See original work').click()
  await expect(page.locator('.playbook-source')).toContainText('Private launch copy.')
  await layouts()
  await page.getByLabel('Title', { exact: true }).fill('Launch a product')
  await button('Save draft').click()
  await expect(page.getByRole('button', { name: /Open source run/ })).toBeVisible()
  const saved = (await state()).playbooks.find((p) => p.createdFrom?.kind === 'work')
  assert.equal(saved.createdFrom.id, task.id)
  assert.equal(saved.versions[0].title, 'Launch a product')
  assert.doesNotMatch(JSON.stringify(saved), /Private launch|Private draft/)
  await page.getByRole('button', { name: /Open source run/ }).click()
  await button('Run notes').click()
  await button('Create Playbook from shared notes').click()
  await button('Add as step').first().click()
  await expect(page.getByLabel('Steps, one per line')).toHaveValue('Check availability before drafting.')
  await layouts()
  await button('Save draft').click()
  await expect(button('Open run with shared notes')).toBeVisible()
  const thread = (await state()).playbooks.find((p) => p.createdFrom?.workId === task.id)
  assert.deepEqual(thread.versions[0].steps, ['Check availability before drafting.'])
  assert.doesNotMatch(JSON.stringify(thread), /One-off launch details/)
  await page.goto(url + 'playbooks/' + chat.id)
  await page.reload()
  await expect(page.getByText('Created from a conversation')).toBeVisible()
  await layouts()
  await page.goto(url + 'playbooks')
  await page.reload()
  await button('New playbook').click()
  await page.getByRole('menuitem', { name: 'From a conversation' }).click()
  await page.getByText('Show request').click()
  await expect(page.locator('.playbook-source')).toContainText('draft_playbook')
  await layouts()
  await page.goto(url + 'learning')
  await page.locator('.learn-feedback > summary').first().click()
  await page.getByText('Save as a test', { exact: true }).click()
  await page.getByLabel('Phrase to flag').fill('elevated coffee')
  await page.getByLabel('Better example').fill('Cocoa with a hint of pear')
  await layouts()
  await button('Save test').click()
  await expect(page.getByText('Saved in Tests')).toBeVisible()
  await page.getByRole('button', { name: /^Tests 1/ }).click()
  await page.getByText('Check a draft', { exact: true }).click()
  await page.getByLabel('Draft text').fill('An ELEVATED coffee experience')
  await expect(page.getByRole('complementary', { name: 'Repeated phrases' })).toContainText(
    'Cocoa with a hint of pear',
  )
  await layouts()
  await button('Remove').click()
  await button('Remove test').click()
  await expect(page.getByText('No correction tests yet')).toBeVisible()
  assert.deepEqual(errors, [])
})
