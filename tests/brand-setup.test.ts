import assert from 'node:assert/strict'
import { test } from 'node:test'
import { grantedTools } from '../src/cloud/agentTools'
import { buildMcpCatalog } from '../src/server/mcpCatalog'
import { getBrandSetup } from '../src/domain/brandSetup'
import { empty } from '../src/domain/empty'
import { archiveRecord, saveRecord } from '../src/domain/knowledge'
import type { Context } from '../src/domain/types'

function setup() {
  const brand = empty('Daoco')
  const ctx: Context = {
    brand,
    actor: { id: 'user', name: 'Owner', role: 'owner', kind: 'person' },
    now: '2027-01-01T00:00:00.000Z',
    event() {},
  }
  const agent = { ...ctx, actor: { id: 'worker', name: 'Agent', role: 'editor', kind: 'agent' } } as const
  const audit = (expectedAssetIds?: unknown) => getBrandSetup.run(agent, { expectedAssetIds })
  const fact = (title: string, body: string, section = 'profile') =>
    saveRecord(ctx, { section, title, body, source: 'https://example.org' })
  function fill() {
    fact('Name', 'Daoco')
    fact('Voice', 'Use a direct tone.', 'guidelines')
    fact('Activation', 'Increase first reviews.', 'goals')
    brand.assets.push(
      { id: 'mark', name: 'mark.png', size: 40, type: 'image/png', key: 'private' },
      { id: 'reel', name: 'reel.mp4', size: 70, type: 'video/mp4', key: 'private' },
    )
    brand.settings.identity = {
      logoAssetId: 'mark',
      colors: ['#112233', '#ffffff', '#0000ff'],
      font: 'Inter',
      tagline: '',
    }
  }
  return { brand, ctx, fact, fill, audit }
}

test('Book guidance never substitutes for saved identity, a linked logo and reusable library media', () => {
  const { brand, fact, audit, fill } = setup()
  fact('Visual identity', 'Use Inter and the blue mark.', 'guidelines')
  const before = structuredClone(brand)
  const result = audit()
  assert.deepEqual(brand, before)
  assert.equal(result.status, 'incomplete')
  assert.equal(result.identity.saved, false)
  assert.equal(result.assets.total, 0)
  assert.match(result.next.join(' '), /website.*upload_asset.*prepare_identity.*get_brand_setup/)
  fill()
  const complete = audit(['mark', 'reel'])
  assert.equal(complete.status, 'ready')
  assert.equal(complete.identity.logoAssetId, 'mark')
  assert.equal(complete.assets.starterMedia, 1)
  assert.doesNotMatch(JSON.stringify(complete), /private/)
  brand.assets.pop()
  assert.equal(audit().status, 'incomplete')
  assert.equal(audit().assets.starterMedia, 0)
})

test('verify receipts and recheck logo and font bindings against this brand', () => {
  const { fill, brand, audit } = setup()
  fill()
  assert.equal(audit(['missing']).status, 'incomplete')
  assert.deepEqual(audit(['mark', 'missing']).assets.missingIds, ['missing'])
  assert.throws(() => audit('mark'), /asset IDs/)
  assert.throws(() => audit(Array(51).fill('a')), /asset IDs/)
  Object.assign(brand.settings.identity, { logoAssetId: 'reel', fontAssetId: 'foreign', colors: ['#444'] })
  const result = audit()
  assert.equal(result.status, 'incomplete')
  assert.equal(result.identity.logo, false)
  assert.equal(result.identity.typography, false)
  assert.equal(result.identity.palette, false)
})

test('possible product exclusions are distinct from Book conflicts and disappear after archival', () => {
  const { ctx, fill, fact, audit } = setup()
  fill()
  const classic = fact('Daoco Classic • Existing customer access', 'Use the legacy login.')
  fact('Classic Plus', 'New product.')
  const exclude = fact(
    'Scope',
    'Exclude Daoco Classic from product lists. Never promote Classic.',
    'guidelines',
  )
  const result = audit()
  assert.equal(result.status, 'needs_review')
  assert.deepEqual(result.book.conflicts, [])
  assert.deepEqual(result.book.possibleExclusions, [
    {
      exclusion: { id: exclude.id, version: 1 },
      activeProfile: { id: classic.id, version: 1 },
    },
  ])
  archiveRecord(ctx, { id: classic.id, baseVersion: 1 })
  assert.equal(audit().status, 'ready')
  fact('Name', 'Another name')
  assert.equal(audit().book.conflicts.length, 1)
  assert.equal(audit().book.undisputed.profile, 1)
})

test('pending proposals are scoped to this agent and never count as current knowledge', () => {
  const { brand, audit, ctx } = setup()
  saveRecord(ctx, { section: 'profile', title: 'Future', body: 'Coming soon.', effectiveFrom: '2027-03-01' })
  const proposal = {
    title: 'private',
    record: { section: 'profile', body: 'private' },
    version: 1,
    status: 'waiting',
    proposalAgentId: 'worker',
  }
  brand.reviews.push(
    { ...proposal, id: 'own' },
    { ...proposal, id: 'peer', proposalAgentId: 'other' },
    { ...proposal, id: 'closed', status: 'approved' },
    { ...proposal, id: 'unrelated', record: undefined },
  )
  const result = audit()
  assert.deepEqual(result.ownPending, { total: 1, proposals: [{ id: 'own', version: 1, status: 'waiting' }] })
  assert.equal(result.book.undisputed.profile, 0)
  assert.doesNotMatch(JSON.stringify(result), /private|peer|closed|unrelated/)
})

test('hosted setup verification is discoverable for Full Brain and hidden from limited connections', async () => {
  const name = 'get_brand_setup'
  const grants = { briefs: true, outcomes: true, proposals: true }
  assert.equal(grantedTools(grants)[name], undefined)
  const full = buildMcpCatalog(grantedTools({ ...grants, independent: true }))
  const result = await full.search(
    { brandId: 'daoco', query: 'verify brand setup', effect: 'read' },
    async () => new Map(),
  )
  assert.ok(result.tools.some((item) => item.name === name))
  const args = { expectedAssetIds: ['mark', 'reel'] }
  assert.deepEqual(full.resolve('call_tool', { brandId: 'daoco', name, arguments: args }), {
    name,
    args: { brandId: 'daoco', ...args },
  })
})
