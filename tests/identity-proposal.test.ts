import test from 'node:test'
import assert from 'node:assert/strict'
import { readIdentityProposal, prepareIdentity } from '../src/domain/identityProposal'
import { context, tools } from '../src/server/catalog'
import { empty } from '../src/domain/empty'

test('identity suggestions validate library IDs, preserve omitted fields, and require a matching editor', () => {
  const brand = empty('Coffee & Co.')
  const actor = { kind: 'person', role: 'editor', id: 'sam', name: 'Sam' } as const
  const ctx = context(brand, { ...actor, kind: 'agent', id: 'agent' })
  ctx.agentOwnerId = actor.id
  ctx.publicOrigin = 'https://example.org'
  const propose = (args: object) => prepareIdentity.run(ctx, args)
  brand.assets.push(
    { id: 'display', name: 'Coffee-Bold.woff2', type: 'font/woff2', size: 2, key: 'private' },
    { id: 'mark', name: 'mark.png', type: 'image/png', size: 3, key: 'private' },
  )
  for (const args of [
    {},
    { fontAssetId: 'foreign' },
    { fontAssetId: 'mark' },
    { logoAssetId: 'display' },
    { bodyFontAssetId: 'display', bodyFont: 'Inter' },
    { colors: ['#ffffff'] },
    { extraColors: ['white'] },
    { tagline: 'x'.repeat(141) },
  ])
    assert.throws(() => propose(args))
  const { before, after, confirmationUrl, applied } = propose({
    fontAssetId: 'display',
    bodyFont: 'Inter',
    logoAssetId: 'mark',
    extraColors: ['#ffffff Warm white', '#123456'],
    tagline: 'Look & see? #1',
  })
  assert.equal(before, null)
  assert.equal(applied, false)
  assert.equal(after.font, 'Coffee Bold')
  assert.deepEqual(after.extraColors, [{ color: '#ffffff', name: 'Warm white' }, { color: '#123456' }])
  assert.ok(!confirmationUrl.includes('private'))
  const query = new URL(confirmationUrl).hash.split('?')[1]
  const parse = () => readIdentityProposal(brand, actor, query)
  assert.deepEqual(parse(), after)
  assert.equal(brand.settings.identity, undefined)
  assert.equal(brand.events.length, 0)
  assert.throws(() => readIdentityProposal(brand, { ...actor, role: 'viewer' }, query), /Sign in/)
  assert.throws(() => readIdentityProposal(brand, { ...actor, id: 'other' }, query), /Sign in/)
  assert.throws(() => readIdentityProposal({ ...brand, id: 'other' }, actor, query), /changed/)
  assert.throws(() => readIdentityProposal(brand, actor, query + '&identity=x'), /Invalid/)
  const tampered = new URLSearchParams(query)
  tampered.set('identity', JSON.stringify({ ...after, logoAssetId: 'foreign' }))
  assert.throws(() => readIdentityProposal(brand, actor, tampered.toString()), /library/)
  tampered.set('identity', JSON.stringify({ ...after, name: 'Rename', expectedActorId: 'x', brandId: 'x' }))
  assert.deepEqual(readIdentityProposal(brand, actor, tampered.toString()), after)
  const file = brand.assets.pop()!
  assert.throws(parse, /library/)
  brand.assets.push(file)
  tools.set_identity.run(context(brand, actor), parse())
  assert.throws(parse, /changed/)
  const next = propose({ font: 'Arial', logoAssetId: '', extraColors: [], bodyFont: '' })
  assert.deepEqual(next.after, { colors: after.colors, font: 'Arial', tagline: after.tagline })
  assert.deepEqual(propose({ tagline: 'Changed' }).after, { ...after, tagline: 'Changed' })
})
