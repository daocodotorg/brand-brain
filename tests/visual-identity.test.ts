import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fontAssetName } from '../src/domain/identity'
import { empty } from '../src/server/db'
import { agentTools, context, tools } from '../src/server/tools'

test('family labels preserve readable Unicode, trim separators and bound long names', () => {
  assert.equal(fontAssetName({ name: '   Café_黑体--Semi.Bold.OTF' }), 'Café 黑体 Semi Bold')
  assert.equal(fontAssetName({ name: '___-.woff' }), 'Custom font')
  assert.equal(fontAssetName({ name: '𠀀'.repeat(90) + '.ttf' }), '𠀀'.repeat(80))
})

test('set_identity binds heading and body to matching brand fonts and clears unused IDs', () => {
  const brand = empty('Finca')
  const ctx = context(brand, { id: 'sam', name: 'Sam', kind: 'person', role: 'editor' })
  brand.assets.push(
    { id: 'one', name: 'Bean_Display.woff2', type: 'font/woff2', size: 100, key: brand.id + '/one' },
    { id: 'two', name: 'Bean-Text.ttf', type: 'font/ttf', size: 100, key: brand.id + '/two' },
    { id: 'logo', name: 'Bean_Display.png', type: 'image/png', size: 100, key: brand.id + '/logo' },
  )
  const original = { colors: ['#111111', '#222222', '#333333'], font: 'Inter', tagline: '' }
  const custom = {
    ...original,
    font: 'Bean Display',
    fontAssetId: 'one',
    bodyFont: 'Bean Text',
    bodyFontAssetId: 'two',
  }
  const save = (args: Record<string, unknown>) => tools.set_identity.run(ctx, args)
  assert.equal(Object.hasOwn(agentTools, 'set_identity'), false)
  assert.deepEqual(save(custom), custom)
  assert.deepEqual(tools.get_context.run(ctx, {}).identity, custom)
  for (const invalid of [
    { fontAssetId: 'foreign' },
    { fontAssetId: 'logo' },
    { fontAssetId: undefined },
    { font: 'Inter' },
    { bodyFont: 'Georgia' },
    { bodyFont: undefined },
    { bodyFontAssetId: 'one' },
    { bodyFontAssetId: undefined },
  ]) {
    assert.throws(() => save({ ...custom, ...invalid }), /font/)
  }
  assert.deepEqual(brand.settings.identity, custom)
  assert.deepEqual(save(original), original)
})
