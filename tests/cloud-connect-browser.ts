import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { chromium, expect } from '@playwright/test'
import { fixture } from './cloudFixture'
import { call, fixtureClient } from './cloudMcpFixture'
import { token } from '../src/cloud/auth'

test(
  'Hosted MCP opens browser sign-in, scopes consent to one brand and returns to the requesting app',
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
    const browser = await chromium.launch({
      channel: process.env.BROWSER_CHANNEL === 'chrome' ? 'chrome' : undefined,
    })
    t.after(() => browser.close())
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const field = (name: string) => page.getByLabel(name, { exact: true })
    async function screens(name: string) {
      for (const colorScheme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 850 })
          await page.evaluate(async () => {
            await document.fonts.ready
          })
          if (name === 'revoke') {
            const dialog = page.locator('dialog.action-confirm')
            await expect(dialog).toBeVisible()
            assert.ok(
              await dialog.evaluate(
                (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
              ),
            )
          } else await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
          assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), name + ' ' + width)
          if (process.env.BRAIN_SCREENSHOTS)
            await page.screenshot({
              path: '.cache/mcp-' + name + '-' + width + '-' + colorScheme + '.png',
              fullPage: true,
              animations: 'disabled',
            })
        }
      }
    }
    const redirect = 'http://127.0.0.1:53428/callback'
    await page.route(redirect + '**', (r) => r.fulfill({ body: 'Back in agent' }))
    const registration = await page.request.post(origin + '/api/mcp/register', {
      data: {
        client_name: 'Studio Writer',
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'none',
      },
    })
    assert.equal(registration.status(), 201)
    const { client_id } = await registration.json()
    const verifier = token()
    const params = new URLSearchParams({
      client_id,
      redirect_uri: redirect,
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      resource: origin + '/mcp',
      state: 'from-my-agent',
    })
    const start = () => page.goto(origin + '/api/mcp/authorize?' + params)
    await page.goto(origin)
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
    await screens('signin')
    await start()
    const ownerInvite = page.getByRole('link', { name: 'Use an owner invitation' })
    const teamInvite = page.getByRole('link', { name: 'Join a brand', exact: true })
    await expect(page.getByText(/Sign in or sign up. No invitation needed/)).toBeVisible()
    await expect(ownerInvite).toBeVisible()
    await expect(teamInvite).toBeVisible()
    await ownerInvite.click()
    await expect(field('Owner invitation code')).toBeVisible()
    await page.getByRole('link', { name: 'Continue without an invitation' }).click()
    await expect(field('Email')).toBeVisible()
    await screens('start')
    const email = 'studio@example.test'
    await field('Email').fill(email)
    await button('Email me a code').click()
    await expect(field('Email code')).toBeVisible()
    await field('Email code').fill(f.codes.get(email)!)
    await button('Sign in').click()
    await field('Brand name').fill('Fieldwork Coffee')
    await expect(field('Agent name')).toHaveValue('Studio Writer')
    await expect(page.getByText('127.0.0.1:53428')).toBeVisible()
    const access = page.getByRole('combobox', { name: 'Brain access', exact: true })
    await expect(access).toHaveValue('brain')
    const mode = page.getByRole('combobox', { name: 'Brand learning' })
    await expect(mode).toHaveValue('adapt')
    await expect(page.getByText(/Your rules require review/)).toBeVisible()
    await expect(page.getByRole('link', { name: 'How learning works' })).toHaveAttribute(
      'href',
      'https://docs.daoco.org/brain/learning',
    )
    await expect(page.getByRole('link', { name: 'Permissions guide' })).toHaveAttribute(
      'href',
      'https://docs.daoco.org/agents/connect#brand-access',
    )
    await expect(page.getByLabel('Drafts and feedback')).toBeChecked()
    await expect(page.getByLabel('Published results')).toBeChecked()
    await screens('first')
    await mode.selectOption('observe')
    await expect(page.getByRole('group', { name: 'Learning sources' })).toHaveCount(0)
    await access.selectOption('proposals')
    await expect(mode).toHaveCount(0)
    await access.selectOption('brain')
    await expect(mode).toHaveValue('observe')
    await mode.selectOption('suggest')
    await page.getByLabel('Published results').uncheck()
    await screens('learning')
    await button('Create brand and connect').click()
    await page.waitForURL(redirect + '**')
    const returned = new URL(page.url())
    assert.equal(returned.searchParams.get('state'), 'from-my-agent')
    assert.equal(returned.searchParams.get('iss'), origin)
    const result = await page.request.post(origin + '/api/mcp/token', {
      form: {
        grant_type: 'authorization_code',
        client_id,
        code: returned.searchParams.get('code')!,
        redirect_uri: redirect,
        resource: origin + '/mcp',
        code_verifier: verifier,
      },
    })
    assert.equal(result.status(), 200)
    const credentials = await result.json()
    assert.ok(credentials.refresh_token)
    const agent = await f.t.run(({ db }) => db.query('agents').unique())
    assert.ok(agent?.independent && agent.briefs && agent.outcomes && agent.proposals)
    assert.deepEqual(agent.modules, [])
    await start()
    await expect(page.getByRole('combobox', { name: 'Brand', exact: true })).toBeVisible()
    await expect(access).toHaveValue('proposals')
    await access.selectOption('brain')
    await expect(page.getByText(/already has learning settings/)).toBeVisible()
    await expect(mode).toHaveCount(0)
    await access.selectOption('book')
    await expect(page.getByText('Optional modules')).toHaveCount(0)
    await expect(page.getByText(/No access to tasks/)).toBeVisible()
    await screens('returning')
    await button('Cancel connection').click()
    await page.waitForURL(redirect + '**')
    assert.equal(new URL(page.url()).searchParams.get('error'), 'access_denied')
    const { brands } = await (await page.request.get(origin + '/api/me')).json()
    assert.equal(brands.length, 1)
    const { brand } = await (await page.request.get(origin + '/api/brands/' + brands[0].id)).json()
    assert.equal(brand.learningAutomation.agentId, agent._id)
    assert.equal(brand.learningAutomation.hourlyRequested, true)
    assert.equal(brand.learningAutomation.results, false)
    assert.equal(brand.learningAutomation.corrections, true)
    assert.equal(brand.learningAutomation.mode, 'review')
    await t.test(
      'OAuth identity link opens an editable preview until the connecting person saves',
      async () => {
        const sdk = await fixtureClient(t, f, origin, credentials.access_token)
        const prepare = (args: object) => call(sdk, 'prepare_identity', { brandId: brand.id, ...args })
        const tagline = 'Coffee & friends? #1'
        const link = await prepare({
          colors: ['#112233', '#ffeedd', '#8899aa'],
          font: 'Instrument Serif',
          bodyFont: 'Instrument Sans',
          tagline,
        })
        const dialog = page.getByRole('dialog', { name: 'Visual identity' })
        const read = () => call(sdk, 'get_context', { brandId: brand.id })
        await page.goto(link.confirmationUrl)
        await expect(dialog.getByLabel('Tagline')).toHaveValue(tagline)
        await dialog.getByRole('button', { name: 'Cancel' }).click()
        await expect(page).toHaveURL(origin + '/#/' + brand.id + '/brain')
        assert.equal((await read()).identity, undefined)
        await page.goto(link.confirmationUrl)
        await expect(dialog).toBeVisible()
        for (const width of [320, 1280])
          for (const colorScheme of ['light', 'dark'] as const) {
            await page.setViewportSize({ width, height: 850 })
            await page.emulateMedia({ colorScheme })
            assert.ok(
              await dialog.evaluate(
                (el) => el.scrollWidth <= el.clientWidth + 1 && document.body.scrollWidth <= innerWidth,
              ),
            )
          }
        await dialog.getByRole('button', { name: 'Save changes' }).click()
        await expect(page).toHaveURL(origin + '/#/' + brand.id + '/brain')
        assert.deepEqual((await read()).identity, link.after)
        await page.goto(link.confirmationUrl)
        await expect(dialog.getByRole('alert')).toContainText('identity changed')
        await dialog.getByRole('button', { name: 'Back to Book' }).click()
        const update = await prepare({ tagline: 'Single origin' })
        await page.goto(update.confirmationUrl)
        await expect(dialog.getByLabel('Tagline')).toHaveValue('Single origin')
        await dialog.getByRole('button', { name: 'Save changes' }).click()
        await expect(dialog).toHaveCount(0)
        assert.deepEqual((await read()).identity, update.after)
      },
    )
    const invitation = await page.request.post(origin + '/api/invites', {
      data: { brandId: brands[0].id, role: 'editor' },
    })
    const { code } = await invitation.json()
    await t.test('Agents and both review views show the brand mode and open its review rules', async () => {
      const base = origin + '/#/' + brands[0].id
      const path = page.getByRole('button', { name: /YOLO mode is .*Account settings → Reviews/ })
      const mode = page.getByRole('switch', { name: 'YOLO mode' })
      await page.goto(base + '/settings/agents')
      await expect(path).toContainText('YOLO mode is off for ' + brands[0].name)
      await path.click()
      await expect(mode).not.toBeChecked()
      await screens('review-rules')
      await mode.click()
      await expect(mode).toBeChecked()
      for (const route of ['/reviews', '/reviews/swipe']) {
        await page.goto(base + route)
        await expect(path).toContainText('YOLO mode is on for ' + brands[0].name)
        await screens(route === '/reviews' ? 'reviews' : 'swipe')
        await path.click()
        await expect(page).toHaveURL(base + '/settings/reviews')
        await expect(mode).toBeChecked()
        await button('Back to reviews').click()
        await expect(page).toHaveURL(base + route)
      }
      await path.click()
      await mode.click()
      await expect(mode).not.toBeChecked()
      await page.goto(base + '/reviews')
      await button('Dismiss YOLO tip').click()
      await expect(path).toHaveCount(0)
      await page.reload()
      await expect(field('Search reviews')).toBeVisible()
      await expect(path).toHaveCount(0)
      await page.goto(base + '/settings/agents')
      await expect(page.locator('#settings-agents')).toBeVisible()
      await expect(path).toHaveCount(0)
    })
    await t.test('Agent settings isolate each connection, including agents with the same name', async () => {
      const brandId = brands[0].id
      const createReader = async (name: string) => {
        const issued = await page.request.post(origin + '/api/agents', {
          data: { brandIds: [brandId], name },
        })
        assert.ok(issued.ok())
        return (await issued.json()).id as string
      }
      const first = await createReader('Analyst')
      const second = await createReader('Analyst')
      await createReader('Proofreader')
      await createReader('Morning digest')
      // Load the agents created by API into a fresh workspace.
      await page.goto('about:blank')
      await page.goto(origin + '/#/' + brandId + '/settings/agents')
      const settings = page.locator('#settings-agents')
      const row = (id: string) => settings.locator('button[aria-labelledby="agent-' + id + '"]')
      const find = field('Find an agent')
      await expect(find).toBeVisible()
      await expect(row(first).locator('.set-agent-meta')).toHaveText('Read only')
      await expect(row(first)).toHaveAccessibleDescription('Read only')
      await expect(settings.getByRole('button', { expanded: true })).toHaveCount(0)
      await row(first).click()
      await expect(settings.getByText('Set up automatic brief pickup')).toHaveCount(0)
      await expect(settings.getByRole('link')).toHaveAttribute('href', '#/' + brandId + '/activity/' + first)
      await button('Edit permissions').click()
      const permissions = settings.getByRole('form', { name: 'Agent permissions' })
      const level = permissions.getByRole('combobox', { name: /^Access for/ }).first()
      await expect(level).toHaveValue('book')
      await level.selectOption('brain')
      await screens('agent-permissions')
      await page.setViewportSize({ width: 320, height: 720 })
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
      await button('Save permissions').click()
      await expect(row(first).locator('.set-agent-meta')).toContainText('Full Brain')
      await expect(row(second).locator('.set-agent-meta')).toHaveText('Read only')
      await button('Pause agent').click()
      await page
        .locator('dialog.action-confirm')
        .getByRole('button', { name: 'Pause agent', exact: true })
        .click()
      await expect(row(first).locator('.set-agent-meta')).toHaveText('Paused')
      await expect(row(second).locator('.set-agent-meta')).toHaveText('Read only')
      await screens('agent-paused')
      await button('Resume agent').click()
      await page
        .locator('dialog.action-confirm')
        .getByRole('button', { name: 'Resume agent', exact: true })
        .click()
      await expect(field('Allow publishing handoffs for this agent')).not.toBeChecked()
      await button('Edit permissions').click()
      await expect(level).toHaveValue('brain')
      await level.selectOption('book')
      await button('Cancel').click()
      await expect(row(first).locator('.set-agent-meta')).toContainText('Full Brain')
      await button('Edit permissions').click()
      await level.selectOption('book')
      await button('Save permissions').click()
      await expect(row(first).locator('.set-agent-meta')).toHaveText('Read only')
      await button('Rotate token').click()
      await page.locator('dialog.action-confirm').getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await button('Rotate token').click()
      await page
        .locator('dialog.action-confirm')
        .getByRole('button', { name: 'Rotate token', exact: true })
        .click()
      await expect(field('One-time credential')).toHaveValue(/^dbb_[\w-]{43}$/)
      await button('Done').click()
      await expect(field('One-time credential')).toHaveCount(0)
      await row(second).focus()
      await page.keyboard.press('Enter')
      await expect(row(first)).toHaveAttribute('aria-expanded', 'false')
      await expect(row(second)).toHaveAttribute('aria-expanded', 'true')
      await expect(settings.getByRole('link')).toHaveAttribute('href', '#/' + brandId + '/activity/' + second)
      await expect(settings.locator('.set-agent-details')).toHaveCount(1)
      await find.fill('ANALYST')
      await expect(settings.locator('.set-agent')).toHaveCount(2)
      const secondLabel = await row(second).locator('b').innerText()
      assert.notEqual(await row(first).locator('b').innerText(), secondLabel)
      await find.fill('missing')
      await button('Clear search').click()
      await find.fill('proposals')
      await expect(row(agent._id)).toBeVisible()
      await expect(row(first)).toHaveCount(0)
      await find.clear()
      await button('Studio Writer').click()
      await expect(button('Rotate token')).toHaveCount(0)
      await expect(settings.locator('.set-agent-grants')).toContainText('Proposals')
      await expect(settings.getByText('Set up automatic brief pickup')).toBeVisible()
      const meta = button('Studio Writer').locator('.set-agent-meta')
      await expect(meta).toHaveCSS('display', 'flex')
      await screens('agent-directory')
      await page.setViewportSize({ width: 320, height: 720 })
      await expect(meta).toHaveCSS('flex-direction', 'column')
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
      await row(second).click()
      await settings.getByRole('link').click()
      const byAgent = field('Filter by agent')
      await expect(byAgent).toHaveValue(second)
      await expect(byAgent.locator('option:checked')).toHaveText(secondLabel)
      // Convex hides manual work assignments while allowing agents to take briefs.
      const existing = await page.request.post(origin + '/api/tools/create_work', {
        headers: { origin },
        data: { brandId, title: 'Check recipients', requestId: crypto.randomUUID() },
      })
      assert.ok(existing.ok())
      await page.goto(origin + '/#/' + brandId + '/work/' + (await existing.json()).id)
      await button('Send to agent').click()
      const recipient = page.getByRole('combobox', { name: 'Assign to' })
      await expect(recipient.locator('option[value="' + agent._id + '"]')).toContainText('Studio Writer')
      await expect(recipient.locator('option[value="' + first + '"]')).toHaveCount(0)
      await recipient.selectOption(agent._id)
      await button('Confirm send').click()
      await expect(page.locator('.work-state')).toHaveText('Queued')
      await button('Run actions').click()
      await page.getByRole('menuitem', { name: 'Reassign' }).click()
      await expect(recipient.locator('option:checked')).toContainText('Studio Writer')
      await button('Go back').click()
      await page.goto(origin + '/#/' + brandId + '/settings/agents')
      await expect(find).toBeVisible()
      await button('Connect agent').click()
      await expect(row(first)).toHaveCount(0)
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
      const copyUrl = button('Copy MCP server URL')
      const dedicated = settings.locator('.set-endpoint code[role="status"]')
      await expect(dedicated).toHaveText(/\/mcp\/[\w-]{43}$/)
      await expect(field('New agent name')).toBeHidden()
      const resource = await dedicated.innerText()
      await screens('dedicated-setup')
      for (let i = 0; i < 2; i++) {
        const visible = await dedicated.innerText()
        await copyUrl.click()
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(visible)
        await expect(copyUrl).toBeEnabled()
        await expect(dedicated).not.toHaveText(visible)
      }
      await page.getByText('Use a bearer token instead').click()
      await screens('bearer-setup')
      await field('New agent name').fill('Launch planner')
      await expect(settings.getByText('Launch planner', { exact: true })).toBeVisible()
      await button('Create agent token').click()
      await expect(page.getByRole('dialog', { name: 'Token for Launch planner' })).toBeVisible()
      await button('Done').click()
      await expect(button('Launch planner')).toHaveAttribute('aria-expanded', 'true')
      await button('Connect agent').click()
      await page.getByText('Use a bearer token instead').click()
      await expect(field('New agent name')).toHaveValue('')
      await button('Cancel').click()
      await row(second).click()
      await button('Revoke').click()
      const popup = page.getByRole('dialog', { name: 'Revoke access for ' + secondLabel + '?' })
      await expect(popup.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await expect(popup).toContainText('all connected brands')
      await screens('revoke')
      await page.keyboard.press('Escape')
      await expect(popup).toHaveCount(0)
      await expect(button('Revoke')).toBeFocused()
      await button('Revoke').click()
      await page
        .locator('dialog.action-confirm')
        .getByRole('button', { name: 'Revoke access', exact: true })
        .click()
      await expect(row(second)).toHaveCount(0)
      await expect(row(first)).toBeVisible()
      await expect(button('Studio Writer')).toBeVisible()
      const botParams = new URLSearchParams(params)
      botParams.set('resource', resource)
      await page.goto(origin + '/api/mcp/authorize?' + botParams)
      await expect(field('Agent name')).toHaveValue('')
      await field('Agent name').fill('Market Researcher')
      await screens('dedicated-consent')
      await button('Connect agent').click()
      await page.waitForURL(redirect + '**')
      const response = await page.request.post(origin + '/api/mcp/token', {
        form: {
          grant_type: 'authorization_code',
          client_id,
          code: new URL(page.url()).searchParams.get('code')!,
          redirect_uri: redirect,
          resource,
          code_verifier: verifier,
        },
      })
      assert.equal(response.status(), 200)
      await page.goto(origin + '/#/' + brandId + '/settings/agents')
      await button('Market Researcher').click()
      await settings.getByText('Connection details and testing').click()
      await expect(settings.locator('.set-endpoint code')).toHaveText(resource)
    })
    await page.context().clearCookies()
    await start()
    await teamInvite.click()
    await field('Invitation code').fill(code)
    await button('Continue').click()
    await page.route(/^https:\/\/(?:accounts\.google\.com|x\.com)\//, (r) => {
      const url = new URL(r.request().url())
      const back = new URL(url.searchParams.get('redirect_uri')!)
      back.searchParams.set('state', url.searchParams.get('state')!)
      back.searchParams.set('code', 'fixture')
      return r.fulfill({ status: 302, headers: { location: back.href } })
    })
    await button('Continue with Google').click()
    await expect(page.getByText('Owner access required')).toBeVisible()
    await expect(button('Connect agent')).toHaveCount(0)
    await screens('member')
    await page.context().clearCookies()
    const prior = process.env.BRAIN_INVITE_ONLY
    const restoreInvites = () => {
      if (prior === undefined) delete process.env.BRAIN_INVITE_ONLY
      else process.env.BRAIN_INVITE_ONLY = prior
    }
    t.after(restoreInvites)
    process.env.BRAIN_INVITE_ONLY = '1'
    await start()
    await expect(page.getByText(/Sign in with your existing account/)).toBeVisible()
    await screens('invited')
    await ownerInvite.click()
    await expect(page.getByRole('link', { name: 'Continue without an invitation' })).toHaveCount(0)
    const invited = 'invited@example.test'
    await field('Owner invitation code').fill(await f.ownerInvite(invited))
    await button('Continue').click()
    await field('Invited email').fill(invited)
    await field('Your name').fill('Lee')
    await button('Email me a code').click()
    await expect(field('Email code')).toBeVisible()
    await field('Email code').fill(f.codes.get(invited)!)
    await button('Continue').click()
    await field('Brand name').fill('Invited Studio')
    await button('Create workspace').click()
    await expect(page.getByRole('combobox', { name: 'Brand', exact: true })).toBeVisible()
    await expect(page.getByRole('option', { name: 'Invited Studio' })).toHaveCount(1)
    await button('Connect agent').click()
    await page.waitForURL(redirect + '**')
    assert.ok(new URL(page.url()).searchParams.has('code'))
    restoreInvites()
    await page.context().clearCookies()
    await start()
    await button('Continue with X').click()
    await expect(field('Brand name')).toBeVisible()
    await button('Cancel connection').click()
    await page.waitForURL(redirect + '**')
    assert.deepEqual((await (await page.request.get(origin + '/api/me')).json()).brands, [])
    await page.goto(origin + '/?connect=expired')
    await expect(page.getByRole('alert')).toContainText('Connect again from your agent')
    assert.deepEqual(errors, [])
  },
)
