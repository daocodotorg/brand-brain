// bun run build && BROWSER_CHANNEL=chrome bun x tsx --test tests/loading-browser.ts
import assert from 'node:assert/strict'
import { after, before, test, type TestContext } from 'node:test'
import { chromium, expect, type Browser, type Page } from '@playwright/test'
import { empty } from '../src/domain/empty'
import { library } from '../src/domain/playbooks'

const origin = 'https://workspace.test'
const brands = [
  { id: 'one', name: 'First Studio', role: 'owner' },
  { id: 'two', name: 'Second Studio', role: 'owner' },
]
const desktop = { width: 1280, height: 800 }
const phone = { width: 375, height: 812 }
const playbooks = /\/assets\/Playbooks-[^/]+\.js$/
let browser: Browser
before(async () => {
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL === 'chrome' ? 'chrome' : undefined,
  })
})
after(() => browser.close())

async function workspace(t: TestContext, count = 0) {
  const page = await browser.newPage({ viewport: desktop })
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    if (path === '/api/me') return route.fulfill({ json: { brands } })
    const brand = brands.find(({ id }) => path === '/api/brands/' + id)
    if (brand)
      return route.fulfill({
        json: {
          brand: {
            ...empty(brand.name),
            id: brand.id,
            playbooks: Array.from({ length: count }, (_, i) => ({
              ...library[0],
              id: String(i),
              origin: 'brand',
              versions: [{ ...library[0].versions[0], title: 'Custom method ' + i }],
            })),
          },
          actor: { id: 'owner', kind: 'person', name: 'Morgan', role: 'owner' },
          asOf: '2026-12-29T12:00:00Z',
        },
      })
    if (path.startsWith('/api/')) return route.abort()
    return route.fulfill({ path: 'dist' + (path === '/' ? '/index.html' : path) })
  })
  return page
}

// Block only the nominated request. All responses come from this build or the mocks above.
async function hold(page: Page, pattern: RegExp) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const requested = page.waitForRequest(pattern)
  await page.route(pattern, async (route) => {
    await gate
    await route.fallback()
  })
  return { requested, release }
}

async function checkLayout(page: Page, name: string) {
  for (const viewport of [desktop, phone]) {
    await page.setViewportSize(viewport)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      const status = page.getByRole('status')
      await expect(status.locator('img')).toBeVisible()
      await expect(status.locator('img')).toHaveCSS('animation-name', 'none')
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
      if (process.env.BRAIN_SCREENSHOTS)
        await page.screenshot({ path: '.cache/' + name + '-' + viewport.width + '-' + colorScheme + '.png' })
    }
  }
}

test('Playbooks loads on intent, keeps navigation usable and reopens without a fallback frame', async (t) => {
  const page = await workspace(t)
  const chunk = await hold(page, playbooks)
  await page.goto(origin + '/#/one/home')
  const nav = page.getByRole('navigation', { name: 'Brand workspace' })
  const tab = (name: string) => nav.getByRole('button', { name, exact: true })
  await tab('Playbooks').focus()
  await chunk.requested
  await expect(page.locator('.bw-head')).toBeVisible()
  await tab('Playbooks').press('Enter')
  await expect(tab('Playbooks')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('status')).toHaveText('Loading Playbooks…')
  await expect(page.locator('.loading-rows > div')).toHaveCount(6)
  await checkLayout(page, 'playbooks')
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await tab('Explore').click()
  await expect(page.locator('.bw-head')).toBeVisible()
  chunk.release()
  await page.goBack()
  const search = page.getByRole('searchbox', { name: 'Search playbooks' })
  await expect(search).toBeVisible()
  await search.fill('no-such-playbook')
  await expect(page.getByRole('status')).toHaveText('No playbooks match.')
  await page.setViewportSize(desktop)
  await tab('Explore').click()
  await expect(page.locator('.bw-head')).toBeVisible()
  const ready = await tab('Playbooks').evaluate(async (button) => {
    if (!(button instanceof HTMLButtonElement)) return false
    button.click()
    await new Promise(requestAnimationFrame)
    return !!document.querySelector('.playbooks-list') && !document.querySelector('[role="status"]')
  })
  assert.ok(ready)
})

test('deep links start code alongside authentication and use the same skeleton while data is pending', async (t) => {
  const page = await workspace(t)
  const entry = await hold(page, /\/assets\/index-[^/]+\.js$/)
  const me = await hold(page, /\/api\/me\?optional=1$/)
  const brand = await hold(page, /\/api\/brands\/one$/)
  const chunk = await hold(page, playbooks)
  await page.goto(origin + '/#/one/playbooks', { waitUntil: 'commit' })
  await entry.requested
  await expect(page.getByRole('status').locator('img')).toBeVisible()
  await expect(page.locator('.loading-lines i').first()).toBeVisible()
  entry.release()
  await Promise.all([me.requested, chunk.requested])
  await expect(page.getByRole('status')).toContainText('Opening your workspace')
  await checkLayout(page, 'startup')
  me.release()
  await brand.requested
  await expect(page.getByRole('status')).toHaveText('Loading Playbooks…')
  await checkLayout(page, 'workspace')
  const before = await page.locator('.loading-rows').boundingBox()
  brand.release()
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible()
  assert.deepEqual(await page.locator('.loading-rows').boundingBox(), before)
  chunk.release()
  await expect(page.locator('.playbooks-list')).toBeVisible()
  const list = await page.locator('.playbooks-list').boundingBox()
  assert.ok(before && list && Math.abs(before.y - list.y) < 2)
})

test('opening a playbook through Find keeps Back and other documents available', async (t) => {
  const page = await workspace(t)
  const chunk = await hold(page, playbooks)
  await page.goto(origin + '/#/one/home')
  await page.getByRole('button', { name: 'Find in brand' }).click()
  await page.getByLabel('Search this brand').fill('behavior diagnosis')
  await page.getByRole('option', { name: /^Behavior diagnosis/ }).click()
  await chunk.requested
  await expect(page.getByRole('status')).toHaveText('Loading playbook…')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Open brand book' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveCount(0)
  chunk.release()
  const documents = page.getByRole('group', { name: 'Open documents' })
  await documents.getByRole('button', { name: 'Behavior diagnosis', exact: true }).click()
  await expect(page.locator('#playbook-title')).toHaveText('Behavior diagnosis')
})

test('a missing app download replaces the startup skeleton with a working reload', async (t) => {
  const page = await workspace(t)
  await page.route(/\/assets\/index-[^/]+\.js$/, (route) => route.abort(), { times: 1 })
  await page.goto(origin + '/#/one/playbooks')
  await expect(page.getByRole('alert')).toContainText('We couldn’t load Daoco')
  await expect(page.locator('.daoco-loading')).toHaveCount(0)
  await page.getByRole('button', { name: 'Reload page' }).click()
  await expect(page.locator('.playbooks-list')).toBeVisible()
})

test('a replaced build offers one manual reload and returns to the requested page', async (t) => {
  const page = await workspace(t)
  let replaced = true
  await page.route(origin + '/', (route) =>
    replaced && route.request().resourceType() === 'fetch'
      ? route.fulfill({
          contentType: 'text/html',
          body: '<script type="module" src="/assets/index-new.js"></script>',
        })
      : route.fallback(),
  )
  await page.route(playbooks, (route) => (replaced ? route.abort() : route.fallback()))
  await page.goto(origin + '/#/one/playbooks')
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('An update is ready')
  await expect(alert).toContainText('Playbooks')
  const reload = page.getByRole('button', { name: 'Reload page' })
  for (const viewport of [desktop, phone]) {
    await page.setViewportSize(viewport)
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(reload).toBeInViewport()
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((a) => a instanceof CSSTransition)
            .map((a) => a.finished),
        ),
      )
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
      if (process.env.BRAIN_SCREENSHOTS)
        await page.screenshot({ path: '.cache/reload-' + viewport.width + '-' + colorScheme + '.png' })
    }
  }
  replaced = false
  await reload.click()
  await expect(page.locator('.playbooks-list')).toBeVisible()
  await expect(page).toHaveURL(origin + '/#/one/playbooks')
})

test('an offline page keeps the shell and detects reconnection without reloading it', async (t) => {
  const page = await workspace(t)
  await page.route(playbooks, (route) => route.abort())
  await page.goto(origin + '/#/one/playbooks')
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('We couldn’t load Playbooks')
  await page.context().setOffline(true)
  await expect(alert).toContainText('You’re offline')
  const reload = page.getByRole('button', { name: 'Reload page' })
  await expect(reload).toBeDisabled()
  await page.context().setOffline(false)
  await expect(reload).toBeEnabled()
  await page.getByRole('button', { name: 'Explore', exact: true }).click()
  await expect(page.locator('.bw-head')).toBeVisible()
})

test('a failed Find download can be dismissed without losing the workspace', async (t) => {
  const page = await workspace(t)
  await page.route(/\/assets\/Find-[^/]+\.js$/, (route) => route.abort())
  await page.goto(origin + '/#/one/home')
  await page.getByRole('button', { name: 'Find in brand' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Find in brand')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.bw-head')).toBeVisible()
})

test('brand switches remove previous content and ignore an out-of-order failure', async (t) => {
  const page = await workspace(t)
  await page.goto(origin + '/#/one/playbooks')
  await page.getByRole('button', { name: /^Behavior diagnosis/ }).click()
  await expect(page.locator('.playbook-reader')).toBeVisible()
  const second = /\/api\/brands\/two$/
  await page.route(second, (route) => route.fulfill({ status: 500, json: { error: 'Late failure' } }))
  const next = await hold(page, second)
  await page.getByRole('button', { name: 'Switch brand' }).click()
  await page.getByRole('menuitemradio', { name: 'Second Studio' }).click()
  await next.requested
  await expect(page.getByRole('status')).toContainText('Loading Explore')
  await expect(page).toHaveTitle('Daoco · Brand Brain')
  await expect(page.locator('body')).not.toContainText(/First Studio|Behavior diagnosis|Morgan/)
  await checkLayout(page, 'switch')
  const work = await hold(page, /\/assets\/AgentRuns-[^/]+\.js$/)
  await page.goto(origin + '/#/one/work')
  await work.requested
  await expect(page.getByRole('status')).toHaveText('Loading Agent runs…')
  await checkLayout(page, 'work')
  work.release()
  await expect(page.locator('.work-page')).toBeVisible()
  const late = page.waitForResponse(second)
  next.release()
  await (await late).finished()
  await expect(page.getByRole('heading', { name: 'No active runs' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('offscreen playbooks remain searchable and keyboard accessible', async (t) => {
  const page = await workspace(t, 1000)
  await page.goto(origin + '/#/one/playbooks')
  const last = page.locator('.playbooks-list').getByRole('button', { name: /^Custom method 999/ })
  await last.focus()
  await expect(last).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(page.locator('#playbook-title')).toHaveText('Custom method 999')
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('searchbox').fill('method 999')
  await expect(page.locator('.playbooks-list button')).toHaveCount(1)
  await expect(last).toBeVisible()
})

test('a mismatched brand response stays private and Retry opens the requested route', async (t) => {
  const page = await workspace(t)
  await page.route(
    /\/api\/brands\/one$/,
    (route) =>
      route.fulfill({
        json: { brand: empty('Wrong brand') },
      }),
    { times: 1 },
  )
  await page.goto(origin + '/#/one/playbooks')
  await expect(page.getByRole('alert')).toContainText('Could not open the selected brand')
  await expect(page.locator('body')).not.toContainText('Wrong brand')
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.locator('.playbooks-list')).toBeVisible()
  await expect(page).toHaveTitle('Playbooks · First Studio · Daoco')
})
