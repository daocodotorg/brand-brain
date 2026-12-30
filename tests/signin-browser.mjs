// Sign-in regressions against a disposable Vite server. Every API and provider response is mocked,
// so this needs no database, SMTP server, OAuth client or network access.
// Run with: node --test tests/signin-browser.mjs
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { createServer } from 'vite'

const email = 'quinn@example.test'
const passphrase = 'correct horse battery'
const brand = {
  id: 'b1',
  name: 'Juniper Press',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  entries: [],
  events: [],
  work: [],
  messages: [],
  agents: [],
  reviews: [],
  assets: [],
  playbooks: [],
  settings: {},
}
const actor = { id: 'p1', name: 'Quinn', role: 'owner', kind: 'person' }
const providers = {
  google: { label: 'Continue with Google', url: 'https://accounts.google.com/o/oauth2/v2/auth?state=mock' },
  x: { label: 'Continue with X', url: 'https://x.com/i/oauth2/authorize?state=mock' },
}
const viewports = {
  '360px touch': { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 800 } },
}

let server, browser, origin, cacheDir
before(async () => {
  // A private cache keeps this run away from a developer's own Vite server.
  cacheDir = await mkdtemp(join(tmpdir(), 'daoco-signin-'))
  server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    cacheDir,
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, hmr: false },
  })
  await server.listen()
  origin = 'http://127.0.0.1:' + server.httpServer.address().port
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL === 'chrome' ? 'chrome' : undefined,
  })
})
after(async () => {
  await browser?.close()
  await server?.close()
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true })
})

const button = (page, name) => page.getByRole('button', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
const invalid = (locator) => locator.evaluate((input) => !input.validity.valid)
const failure = (status, error) => ({ status, body: { error } })

/** Holds a response open so the pending state can be checked without racing it. */
function held() {
  let release
  const response = new Promise((resolve) => (release = resolve))
  return { response, release }
}

async function fits(page, name) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  assert.ok(overflow <= 1, name + ' overflows horizontally by ' + overflow + 'px')
}

async function workspace(page) {
  await expect(page.getByText(brand.name, { exact: true }).filter({ visible: true }).first()).toBeVisible()
  await expect(page.locator('form', { has: field(page, 'Email') })).toHaveCount(0)
}

/** `queue` answers one request; an empty queue on a POST fails the test. */
async function open(t, options, { path = '/', status, clock = false, media } = {}) {
  const context = await browser.newContext({ ...options, ...media, serviceWorkers: 'block' })
  t.after(() => context.close())
  context.setDefaultTimeout(10_000)
  const calls = []
  const problems = []
  const queues = new Map()
  const app = { signedIn: false, statuses: 0 }
  const queue = (route, ...replies) => queues.set(route, [...(queues.get(route) ?? []), ...replies])
  const sent = (route) => calls.filter((c) => c.route === route).map((c) => c.body)

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue()
    if (Object.values(providers).some((p) => p.url === url.href))
      return route.fulfill({ contentType: 'text/html', body: '<h1>Provider</h1>' })
    if (url.origin !== origin) {
      problems.push('Outside request: ' + url.origin)
      return route.abort()
    }
    const json = (code, body) => route.fulfill({ status: code, json: body })
    const name = url.pathname.slice('/api/'.length)
    if (request.method() === 'GET') {
      if (name === 'status') {
        app.statuses++
        const reply = status?.(app.statuses) ?? { setup: false, providers: ['google', 'x'], email: true }
        return reply === 'offline' ? route.abort() : json(200, reply)
      }
      if (name === 'me')
        return app.signedIn
          ? json(200, { actor, brands: [{ id: brand.id, name: brand.name, role: actor.role }] })
          : json(401, { error: 'Session expired' })
      if (name === 'brands/' + brand.id && app.signedIn) return json(200, { brand, actor })
    }
    calls.push({ route: name, body: request.postDataJSON() })
    let reply = queues.get(name)?.shift()
    if (!reply) {
      problems.push('Unexpected ' + request.method() + ' /api/' + name)
      return json(500, { error: 'Unexpected request' })
    }
    if (reply.response) reply = await reply.response
    if (reply === 'offline') return route.abort()
    if (reply.signIn) app.signedIn = true
    return json(reply.status ?? 200, reply.body ?? { ok: true })
  })

  const page = await context.newPage()
  page.on('pageerror', (e) => problems.push('Page error: ' + e.message))
  if (clock) await page.clock.install()
  await page.goto(origin + path)
  const press = (locator) => (options.hasTouch ? locator.tap() : locator.click())
  const finish = () => assert.deepEqual(problems, [])
  return { page, queue, sent, press, finish, statusCalls: () => app.statuses }
}

async function reachCode(ui) {
  const { page, press, queue } = ui
  queue('auth/email/start', {})
  await field(page, 'Email').pressSequentially(email)
  await press(button(page, 'Email me a sign-in code'))
  await expect(heading(page, 'Check your inbox')).toBeVisible()
}

for (const [size, options] of Object.entries(viewports)) {
  test(size + ': offers every sign-in method in a usable layout', async (t) => {
    const { page, finish, press, statusCalls } = await open(t, options)
    await expect(heading(page, 'Welcome back')).toBeVisible()
    await expect(field(page, 'Email')).toHaveAttribute('autocomplete', 'email')
    await expect(field(page, 'Password')).toHaveAttribute('autocomplete', 'current-password')
    const actions = [...Object.values(providers).map((p) => p.label), 'Sign in', 'Email me a sign-in code']
    for (const name of actions) {
      const target = button(page, name)
      await expect(target).toBeVisible()
      await expect(target).toBeEnabled()
      await target.scrollIntoViewIfNeeded()
      const box = await target.boundingBox()
      assert.ok(box.height >= 44, name + ' is shorter than a 44px touch target')
      assert.ok(box.x >= 0 && box.x + box.width <= options.viewport.width, name + ' is clipped')
    }
    await expect(page.getByRole('alert')).toHaveCount(0)
    await fits(page, 'Sign in')

    await field(page, 'Password').pressSequentially(passphrase)
    await expect(field(page, 'Password')).toHaveAttribute('type', 'password')
    await press(button(page, 'Show password'))
    await expect(field(page, 'Password')).toHaveAttribute('type', 'text')
    await press(button(page, 'Hide password'))
    await expect(field(page, 'Password')).toHaveAttribute('type', 'password')
    await expect(field(page, 'Password')).toHaveValue(passphrase)
    assert.equal(statusCalls(), 1, 'Sign-in should use the methods already fetched by App')
    finish()
  })

  for (const [provider, { label, url }] of Object.entries(providers)) {
    test(size + ': ' + label + ' recovers from an error, then redirects', async (t) => {
      const { page, queue, sent, press, finish } = await open(t, options)
      const route = 'auth/' + provider + '/start'
      const first = held()
      queue(route, first, 'offline', { body: { url } })
      await press(button(page, label))
      await expect(page.locator('form')).toHaveAttribute('aria-busy', 'true')
      for (const name of [providers.google.label, providers.x.label, 'Sign in', 'Email me a sign-in code'])
        await expect(button(page, name)).toBeDisabled()
      first.release(failure(429, 'Too many pending sign-ins. Try again later.'))
      await expect(page.getByRole('alert')).toHaveText('Too many pending sign-ins. Try again later.')
      await expect(button(page, label)).toBeFocused()
      await expect(page.getByRole('alert')).toBeInViewport()
      await expect(page.locator('form')).toHaveAttribute('aria-busy', 'false')
      await expect(field(page, 'Email')).toHaveValue('')
      await fits(page, label + ' error')

      await press(button(page, label))
      await expect(page.getByRole('alert')).toContainText('Check your connection')
      await expect(button(page, label)).toBeFocused()
      await press(button(page, label))
      await page.waitForURL(url)
      assert.deepEqual(sent(route), [{}, {}, {}])
      finish()
    })
  }

  test(size + ': explains a failed provider return once', async (t) => {
    const { page, finish } = await open(t, options)
    for (const [code, message] of [
      ['unlinked', /isn’t linked to anyone/],
      ['expired', /no longer valid|expired/],
      ['cancelled', /cancelled/],
      ['conflict', /already in use/],
      ['failed', /couldn’t complete that sign-in/],
      ['<b>unknown</b>', /couldn’t complete that sign-in/],
      ['constructor', /couldn’t complete that sign-in/],
    ]) {
      await page.goto(origin + '/?authError=' + encodeURIComponent(code))
      await expect(page.getByRole('alert')).toHaveText(message)
      await expect(page.getByRole('alert')).toBeFocused()
      await expect(page).toHaveURL(origin + '/')
      await expect(button(page, providers.google.label)).toBeEnabled()
      await fits(page, code)
    }
    await page.reload()
    await expect(heading(page, 'Welcome back')).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
    finish()
  })

  test(size + ': signs in with an emailed code after correcting mistakes', async (t) => {
    const { page, queue, sent, press, finish } = await open(t, options)
    const send = button(page, 'Email me a sign-in code')
    await press(send)
    assert.ok(await invalid(field(page, 'Email')))
    await expect(field(page, 'Email')).toBeFocused()
    await field(page, 'Email').pressSequentially('quinn')
    await press(send)
    assert.ok(await invalid(field(page, 'Email')))
    assert.deepEqual(sent('auth/email/start'), [], 'An invalid address must not be sent')

    const delivery = held()
    queue('auth/email/start', failure(503, 'Email sign-in is unavailable.'), 'offline', delivery)
    await field(page, 'Email').pressSequentially('@example.test')
    await press(send)
    await expect(page.getByRole('alert')).toHaveText('Email sign-in is unavailable.')
    await expect(field(page, 'Email')).toHaveValue(email)
    await press(send)
    await expect(page.getByRole('alert')).toContainText('Check your connection')
    await press(send)
    await expect(send).toBeDisabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
    delivery.release({})

    await expect(heading(page, 'Check your inbox')).toBeVisible()
    await expect(page.getByText(email)).toBeVisible()
    await expect(page.locator('form header')).toContainText('8-digit code')
    await expect(page.locator('form header')).not.toContainText(/sent|delivered/i)
    await expect(field(page, 'Password')).toHaveCount(0)
    const code = field(page, 'Sign-in code')
    await expect(code).toBeFocused()
    await expect(code).toHaveAttribute('autocomplete', 'one-time-code')
    await expect(code).toHaveAttribute('inputmode', 'numeric')
    await fits(page, 'Sign-in code')

    await press(button(page, 'Verify code'))
    for (const value of ['123', '123456', '1234567', '123456789', '123a4567']) {
      await code.fill(value)
      await code.press('Enter')
      assert.ok(await invalid(code))
    }
    assert.deepEqual(sent('auth/email/verify'), [], 'Only eight digits should reach verification')

    const expired = 'Invalid or expired code. Request a new code and try again.'
    const verified = held()
    queue('auth/email/verify', failure(401, expired), verified)
    await code.fill('')
    await code.pressSequentially('1234 5678')
    await expect(code).toHaveValue('12345678')
    await press(button(page, 'Verify code'))
    await expect(page.getByRole('alert')).toHaveText(expired)
    await expect(code).toHaveValue('12345678')
    await expect(code).toBeFocused()
    await expect(code).toHaveAttribute('aria-invalid', 'true')
    await fits(page, 'Code error')
    await code.pressSequentially('87654321')
    await expect(code).toHaveValue('87654321')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await press(button(page, 'Verify code'))
    await expect(button(page, 'Verify code')).toBeDisabled()
    await expect(button(page, 'Back to sign in')).toBeDisabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
    verified.release({ signIn: true })
    await workspace(page)
    assert.deepEqual(sent('auth/email/start'), [{ email }, { email }, { email }])
    assert.deepEqual(sent('auth/email/verify'), [
      { email, code: '12345678' },
      { email, code: '87654321' },
    ])
    assert.ok(!page.url().includes('quinn') && !page.url().includes('87654321'))
    finish()
  })

  test(size + ': resends a code and lets people change address', async (t) => {
    const ui = await open(t, options, { clock: true })
    const { page, queue, sent, press, finish } = ui
    await page.clock.pauseAt(new Date(Date.now() + 5_000))
    await reachCode(ui)
    await expect(button(page, 'Resend in 60s')).toBeDisabled()
    const code = field(page, 'Sign-in code')
    await code.pressSequentially('1234')
    const resend = button(page, 'Resend code')
    await page.clock.fastForward(59_000)
    await expect(button(page, 'Resend in 1s')).toBeDisabled()
    await page.clock.fastForward(1000)
    await expect(resend).toBeEnabled()

    queue('auth/email/start', failure(503, 'Email sign-in is unavailable.'), {})
    await press(resend)
    await expect(page.getByRole('alert')).toHaveText('Email sign-in is unavailable.')
    await expect(resend).toBeEnabled()
    await expect(resend).toBeFocused()
    await expect(code).not.toHaveAttribute('aria-invalid', 'true')
    await press(resend)
    await expect(page.getByRole('status')).toHaveText('New code requested. Use the most recent email.')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Resend in \d+s$/ })).toBeDisabled()
    await expect(code).toHaveValue('1234')
    await fits(page, 'Resend')

    await press(button(page, 'Back to sign in'))
    await expect(heading(page, 'Welcome back')).toBeVisible()
    await expect(field(page, 'Email')).toHaveValue(email)
    await expect(field(page, 'Email')).toBeFocused()
    await expect(button(page, providers.x.label)).toBeEnabled()
    await press(button(page, 'Enter your sign-in code'))
    await expect(code).toBeFocused()
    assert.equal(sent('auth/email/start').length, 3, 'Returning to the code must respect the cooldown')
    await press(button(page, 'Back to sign in'))
    const other = 'robin@example.test'
    queue('auth/email/start', {})
    await field(page, 'Email').fill(other)
    await press(button(page, 'Email me a sign-in code'))
    await expect(page.getByText(other)).toBeVisible()
    await expect(code).toHaveValue('')
    assert.deepEqual(sent('auth/email/start').at(-1), { email: other })
    finish()
  })

  test(size + ': signs in with a password after a rejected attempt', async (t) => {
    const { page, queue, sent, press, finish } = await open(t, options)
    await press(button(page, 'Sign in'))
    await expect(field(page, 'Email')).toBeFocused()
    assert.deepEqual(sent('login'), [])
    queue('login', failure(401, 'Email or password is incorrect.'), { signIn: true })
    await field(page, 'Email').pressSequentially(email)
    await field(page, 'Password').pressSequentially('wrong')
    await press(button(page, 'Sign in'))
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.')
    await expect(field(page, 'Email')).toHaveValue(email)
    await field(page, 'Password').fill(passphrase)
    await field(page, 'Password').press('Enter')
    await workspace(page)
    assert.deepEqual(sent('login'), [
      { email, password: 'wrong' },
      { email, password: passphrase },
    ])
    finish()
  })

  test(size + ': carries an invitation into a provider sign-up', async (t) => {
    const { page, queue, sent, press, finish } = await open(t, options)
    await press(button(page, 'I have an invitation'))
    await expect(heading(page, 'Join a brand')).toBeVisible()
    await expect(field(page, 'Invitation code')).toBeFocused()
    await expect(button(page, 'Email me a sign-in code')).toHaveCount(0)
    await press(button(page, providers.google.label))
    assert.ok(await invalid(field(page, 'Invitation code')))
    assert.deepEqual(sent('auth/google/start'), [], 'A sign-up needs its invitation')

    queue('auth/google/start', failure(403, 'Invitation is invalid or expired'), {
      body: { url: providers.google.url },
    })
    await field(page, 'Invitation code').pressSequentially('invite-1')
    await press(button(page, providers.google.label))
    await expect(page.getByRole('alert')).toHaveText('Invitation is invalid or expired')
    await expect(field(page, 'Invitation code')).toHaveValue('invite-1')
    await fits(page, 'Join')

    await press(button(page, 'Back to sign in'))
    await expect(heading(page, 'Welcome back')).toBeVisible()
    await expect(field(page, 'Email')).toBeFocused()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await press(button(page, 'I have an invitation'))
    await field(page, 'Invitation code').pressSequentially('invite-2')
    await press(button(page, providers.google.label))
    await page.waitForURL(providers.google.url)
    assert.deepEqual(sent('auth/google/start'), [{ invite: 'invite-1' }, { invite: 'invite-2' }])
    finish()
  })

  test(size + ': keeps password sign-in when other methods are unavailable', async (t) => {
    const setup = { setup: false, providers: [], email: false }
    const { page, queue, finish, statusCalls } = await open(t, options, { status: () => setup })
    await expect(heading(page, 'Welcome back')).toBeVisible()
    await expect(page.getByText(/This Brain is already set up/)).toBeVisible()
    await expect(field(page, 'Setup code')).toHaveCount(0)
    for (const name of [providers.google.label, providers.x.label, 'Email me a sign-in code'])
      await expect(button(page, name)).toHaveCount(0)
    queue('login', { signIn: true })
    await field(page, 'Email').fill(email)
    await field(page, 'Password').fill(passphrase)
    await field(page, 'Password').press('Enter')
    await workspace(page)
    assert.equal(statusCalls(), 1)
    finish()
  })

  test(size + ': stops decorative motion on request', async (t) => {
    const ui = await open(t, options, { media: { reducedMotion: 'reduce' } })
    await expect(button(ui.page, providers.google.label)).toBeVisible()
    const running = () => ui.page.evaluate(() => document.getAnimations().length)
    assert.equal(await running(), 0)
    await reachCode(ui)
    assert.equal(await running(), 0)
    ui.finish()
  })
}

test('on an existing Brain, password enrollment is only offered with a team invitation', async (t) => {
  const { page, queue, sent, finish } = await open(t, viewports.desktop, {
    status: () => ({ setup: false, providers: [], email: false }),
  })
  await expect(field(page, 'Your name')).toHaveCount(0)
  await expect(button(page, 'Create workspace')).toHaveCount(0)
  await button(page, 'I have an invitation').click()
  await field(page, 'Your name').fill('Quinn')
  await field(page, 'Email').fill(email)
  await field(page, 'Password').fill(passphrase)
  await button(page, 'Join brand').click()
  await expect(field(page, 'Invitation code')).toBeFocused()
  assert.deepEqual(sent('join'), [])
  queue('join', { signIn: true })
  await field(page, 'Invitation code').fill('team')
  await button(page, 'Join brand').click()
  await workspace(page)
  assert.deepEqual(sent('join'), [{ invite: 'team', name: 'Quinn', email, password: passphrase }])
  assert.deepEqual(sent('setup'), [])
  finish()
})

test('first owner verifies the code before entering brand or personal details', async (t) => {
  const { page, queue, sent, finish } = await open(t, viewports.desktop, {
    status: () => ({ setup: true, providers: [], email: false }),
  })
  const verify = button(page, 'Verify code')
  await expect(heading(page, 'Create your Brain')).toBeVisible()
  await expect(page.getByText(/No invitation needed/)).toBeVisible()
  await expect(field(page, 'Invitation code')).toHaveCount(0)
  await expect(button(page, 'I have an invitation')).toHaveCount(0)
  await expect(verify).toBeVisible()
  await expect(field(page, 'Password')).toHaveCount(0)
  await expect(field(page, 'Brand name')).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.getByText('Where do I find the code?').click()
  await expect(page.getByText('docker compose logs app')).toBeVisible()
  await fits(page, 'Setup instructions')
  queue('setup/verify', failure(403, 'Incorrect code'), {})
  await field(page, 'Setup code').fill('wrong')
  await verify.click()
  await expect(page.getByRole('alert')).toHaveText('Incorrect code')
  await expect(field(page, 'Setup code')).toBeFocused()
  await field(page, 'Setup code').fill('app-1  | First owner setup token: example-code  ')
  await verify.click()
  await expect(field(page, 'Brand name')).toBeFocused()
  await expect(page.getByLabel('Current goal')).not.toBeVisible()
  assert.deepEqual(sent('setup/verify'), [{ setupToken: 'wrong' }, { setupToken: 'example-code' }])
  await field(page, 'Brand name').fill('Juniper')
  await button(page, 'Continue').click()
  const create = button(page, 'Create workspace')
  await expect(create).toBeInViewport({ ratio: 1 })
  for (const width of [1280, 861, 860, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await fits(page, 'Setup at ' + width + 'px')
    const toggle = button(page, 'Show password')
    const box = await toggle.boundingBox()
    const input = await field(page, 'Password').boundingBox()
    assert.ok(box.width >= 44 && box.height >= 44)
    assert.ok(box.x + box.width <= input.x + input.width + 1)
    assert.ok(Math.abs(box.y + box.height - input.y - input.height) <= 1)
  }
  await field(page, 'Your name').fill('Quinn')
  await field(page, 'Email').fill(email)
  await field(page, 'Password').fill(passphrase)
  await button(page, 'Show password').click()
  await expect(field(page, 'Password')).toHaveAttribute('type', 'text')
  await button(page, 'Edit brand').click()
  await expect(field(page, 'Brand name')).toHaveValue('Juniper')
  await field(page, 'Brand name').fill(brand.name)
  await page.getByText('Add brand details').click()
  await expect(page.getByLabel('About the brand')).toBeVisible()
  await fits(page, 'Expanded mobile setup')
  await button(page, 'Continue').click()
  await expect(field(page, 'Password')).toHaveAttribute('type', 'password')
  await expect(field(page, 'Password')).toHaveValue(passphrase)
  assert.deepEqual(sent('setup'), [])
  queue('setup', { signIn: true })
  await create.click()
  await workspace(page)
  assert.deepEqual(sent('setup'), [
    { setupToken: 'example-code', brand: brand.name, name: 'Quinn', email, password: passphrase },
  ])
  finish()
})

test('first-owner OAuth needs only verified installation and brand data, and recovers after restart', async (t) => {
  const { page, queue, sent, finish } = await open(t, viewports.desktop, {
    status: () => ({ setup: true, providers: ['google', 'x'], email: true }),
  })
  queue('setup/verify', {}, {})
  await field(page, 'Setup code').fill('first-code')
  await button(page, 'Verify code').click()
  await field(page, 'Brand name').fill(brand.name)
  await page.getByText('Add brand details').click()
  await field(page, 'Current goal').fill('Launch')
  await button(page, 'Continue').click()
  await field(page, 'Password').fill('draft')
  queue('auth/x/start', failure(403, 'Invalid setup token'))
  await button(page, providers.x.label).click()
  await expect(page.getByRole('alert')).toContainText('setup code has changed')
  await field(page, 'Setup code').fill('new-code')
  await button(page, 'Verify code').click()
  await expect(field(page, 'Brand name')).toHaveValue(brand.name)
  await button(page, 'Continue').click()
  await expect(field(page, 'Password')).toHaveValue('')
  queue('auth/google/start', { body: { url: providers.google.url } })
  await button(page, providers.google.label).click()
  await expect(heading(page, 'Provider')).toBeVisible()
  assert.deepEqual(sent('auth/x/start'), [{ setupToken: 'first-code', brand: brand.name, goal: 'Launch' }])
  assert.deepEqual(sent('auth/google/start'), [{ setupToken: 'new-code', brand: brand.name, goal: 'Launch' }])
  finish()
})

test('desktop: completes email sign-in by keyboard alone', async (t) => {
  const { page, queue, finish } = await open(t, viewports.desktop)
  await expect(button(page, providers.google.label)).toBeVisible()
  const next = async (locator) => {
    await page.keyboard.press('Tab')
    await expect(locator).toBeFocused()
  }
  await next(button(page, providers.google.label))
  await next(button(page, providers.x.label))
  await next(field(page, 'Email'))
  await page.keyboard.type(email)
  await next(field(page, 'Password'))
  await next(button(page, 'Show password'))
  await next(button(page, 'Sign in'))
  await next(button(page, 'Email me a sign-in code'))
  queue('auth/email/start', {})
  await page.keyboard.press('Enter')
  await expect(field(page, 'Sign-in code')).toBeFocused()
  queue('auth/email/verify', { signIn: true })
  await page.keyboard.type('12345678')
  await page.keyboard.press('Enter')
  await workspace(page)
  finish()
})

function convexStatus() {
  return {
    setup: false,
    providers: [],
    email: true,
    candidate: true,
    deployment: { edition: 'hosted' },
  }
}

test('self-hosted Convex separates server setup from team invitations', async (t) => {
  const { page, queue, sent, finish } = await open(t, viewports['360px touch'], {
    status: () => ({
      ...convexStatus(),
      deployment: { edition: 'self-hosted' },
      localInbox: true,
    }),
  })
  await page.getByRole('link', { name: 'Create your Brain' }).click()
  await expect(page.getByText('bun run self-host:convex setup YOUR_EMAIL')).toBeVisible()
  await expect(field(page, 'Setup code')).toHaveAttribute('type', 'password')
  await expect(field(page, 'Owner invitation code')).toHaveCount(0)
  await fits(page, 'Convex owner setup')
  await button(page, 'Continue').click()
  await expect(page.getByRole('alert')).toContainText('setup code')
  assert.deepEqual(sent('hosted/check-invite'), [])
  queue(
    'hosted/check-invite',
    failure(403, 'Check your invitation and email, or ask for a new invitation.'),
    {},
  )
  await field(page, 'Setup code').fill('expired')
  await button(page, 'Continue').click()
  await expect(page.getByRole('alert')).toContainText('generate a new setup code')
  await field(page, 'Setup code').fill('local-owner')
  await button(page, 'Continue').click()
  await field(page, 'Email').fill(email)
  await field(page, 'Your name').fill('Quinn')
  queue('hosted/code', {})
  await button(page, 'Get a local code').click()
  await expect(page.getByText(/bun run self-host:convex code/)).toBeVisible()
  assert.deepEqual(sent('hosted/code'), [{ email, invite: 'local-owner', purpose: 'owner' }])
  await page.goto(origin + '/#join')
  await expect(field(page, 'Invitation code')).toBeVisible()
  await expect(field(page, 'Setup code')).toHaveCount(0)
  await field(page, 'Invitation code').fill('team')
  queue('hosted/check-invite', {})
  await button(page, 'Continue').click()
  await expect(heading(page, 'Join your team')).toBeVisible()
  assert.deepEqual(sent('hosted/check-invite').at(-1), { invite: 'team', purpose: 'join' })
  finish()
})

test('hosted access routes, auth errors and private links bypass the public tour', async (t) => {
  let edition = 'hosted'
  const { page, finish } = await open(t, viewports.desktop, {
    path: '/?reset=1#signin',
    status: () => {
      const status = convexStatus()
      status.deployment.edition = edition
      return status
    },
  })
  await expect(heading(page, 'Welcome back')).toBeVisible()
  for (const [route, title] of [
    ['#join', 'Join a brand'],
    ['#import', 'Create a workspace'],
    ['#/b1/reviews', 'Welcome back'],
    ['?authError=expired#social', 'Welcome back'],
  ]) {
    await page.goto(origin + '/' + route)
    await expect(heading(page, title)).toBeVisible()
  }
  await expect(page.getByRole('alert')).toContainText('no longer valid')
  edition = 'self-hosted'
  await page.goto(origin + '/?reset=2#search')
  await expect(heading(page, 'Welcome back')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Daoco' })).toHaveCount(0)
  finish()
})
