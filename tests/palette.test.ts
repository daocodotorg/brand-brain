import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { brandPalette } from '../src/domain/identity'
import { exportBrand, importBrand } from '../src/server/archive'
import { empty } from '../src/server/db'
import { agentTools, context, tools } from '../src/server/tools'
import { videoFormats, videoStyle } from '../src/web/VideoStyle'

const base = { colors: ['#112233', '#fafafa', '#ff5500'], font: 'Georgia', tagline: '' }
const extraColors = [{ name: 'Moss', color: '#556b2f' }, { color: '#ABCDEF' }]
const noFile = async (): Promise<Uint8Array> => assert.fail('No files expected')

function setup() {
  const brand = empty('Studio')
  const editor = context(brand, { id: 'p', name: 'Pat', kind: 'person', role: 'editor' })
  const agent = context(brand, { id: 'a', name: 'Assistant', kind: 'agent', role: 'viewer' })
  const save = (args: Record<string, unknown>) => tools.set_identity.run(editor, args)
  const brief = (args = {}) => agentTools.get_brief.run(agent, { task: 'Design a poster', ...args })
  return { brand, save, brief }
}

test('identities with three colors stay valid, and extra colors can be added and removed', () => {
  const { brand, save } = setup()
  assert.deepEqual(save(base), base)
  const edit = (args: object) => ({
    ...base,
    ...args,
    baseName: brand.name,
    baseIdentity: structuredClone(brand.settings.identity),
  })
  const added = edit({ extraColors })
  assert.deepEqual(save(added), { ...base, extraColors })
  assert.throws(() => save(added), { status: 409 })
  assert.deepEqual(save(edit({ extraColors: [] })), base)
})

test('names are optional and normalized, and invalid extras leave the identity unchanged', () => {
  const { brand, save } = setup()
  const saved = save({
    ...base,
    extraColors: [
      { name: '  Deep \n moss ', color: '#556b2f', secret: 'x' },
      { name: ' ', color: '#abcdef' },
    ],
  })
  assert.deepEqual(saved.extraColors, [{ name: 'Deep moss', color: '#556b2f' }, { color: '#abcdef' }])
  for (const invalid of [
    'red',
    [null],
    ['#ffffff'],
    [{ color: '#fff' }],
    [{ name: 'No color' }],
    [{ name: 7, color: '#ffffff' }],
    [{ name: 'x'.repeat(61), color: '#ffffff' }],
    [{ name: 'a\0b', color: '#ffffff' }],
  ])
    assert.throws(() => save({ ...base, extraColors: invalid }), { status: 400 })
  assert.deepEqual(brand.settings.identity, saved)
})

test('labels keep the three roles first and number unnamed colors', () => {
  assert.deepEqual(
    brandPalette({ ...base, extraColors }).map((item) => item.name),
    ['Ink', 'Paper', 'Accent', 'Moss', 'Extra color 2'],
  )
  assert.equal(brandPalette(base).length, 3)
})

test('briefs include extras, and a long palette cannot displace the core identity', () => {
  const { brand, save, brief } = setup()
  save({ ...base, extraColors })
  assert.deepEqual(brief().identity, { ...base, extraColors })
  const many = Array.from({ length: 500 }, (_, i) => ({
    color: '#' + i.toString(16).padStart(6, '0'),
  }))
  assert.equal(save({ ...base, extraColors: many }).extraColors.length, 500)
  assert.equal(brief().identity.extraColors.length, 500)
  const small = brief({ budget: 200 })
  assert.deepEqual(small.identity, base)
  assert.deepEqual(small.omitted, [
    { ref: brand.id + '#extra-colors', title: 'Extra brand colors', required: false },
  ])
})

test('archives round-trip old and extended palettes and list them in the readable book', async () => {
  for (const identity of [base, { ...base, extraColors }]) {
    const { brand, save } = setup()
    save(identity)
    const zip = await exportBrand(brand, noFile)
    const book = strFromU8(unzipSync(zip)['brand/book.md'])
    for (const { name, color } of brandPalette(identity)) assert.ok(book.includes(`- ${name}: ${color}`))
    const restored = await importBrand(zip, crypto.randomUUID(), async () => {})
    assert.deepEqual(restored.settings.identity, identity)
  }
})

test('video styles name extra colors and stay within the playbook size with a long palette', () => {
  const { body } = videoStyle(videoFormats[0], { ...base, extraColors })
  assert.match(body, /for accents\. Supporting colors: Moss #556b2f, Extra color 2 #ABCDEF\. Check/)
  assert.doesNotMatch(videoStyle(videoFormats[0], base).body, /Supporting/)
  const long = videoStyle(videoFormats[0], {
    ...base,
    extraColors: Array.from({ length: 5000 }, () => ({ color: '#123456' })),
  })
  assert.match(long.body, /plus \d+ more in the brand identity\./)
  assert.ok(long.body.length < 6000)
})
