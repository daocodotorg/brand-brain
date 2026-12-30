import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { strFromU8, unzipSync } from 'fflate'
import { Hono } from 'hono'
import type { Actor, Args } from '../src/domain/types'
import { exportBrand, importBrand } from '../src/server/archive'
import { empty } from '../src/server/db'
import { mountMcp } from '../src/server/mcp'
import { agentTools, context, tools } from '../src/server/tools'

const owner: Actor = { id: 'owner', name: 'Owner', role: 'owner', kind: 'person' }
const agent: Actor = { id: 'a', name: 'Agent', role: 'editor', kind: 'agent' }
const record = { section: 'library', title: 'Welcome', body: 'Show the next step.' }
const later = '2099-01-01'
function setup() {
  const brand = empty('Studio')
  const run = (name: string, args: Args = {}, actor = owner) => tools[name].run(context(brand, actor), args)
  return { brand, run }
}

test('a category belongs to a revision, survives omission, and can be cleared or restored', () => {
  const { brand, run } = setup()
  for (const category of [null, 42, ['Emails'], 'x'.repeat(61), 'two\nlines']) {
    assert.throws(() => run('save_record', { ...record, category }), /category/)
  }
  assert.equal(brand.entries.length, 0)
  const { id } = run('save_record', { ...record, category: '  Emails  ' })
  assert.equal(run('get_record', { id }).category, 'Emails')
  const existing = { ...record, id, baseVersion: 1 }
  assert.equal(run('save_record', existing).status, 'unchanged')
  assert.equal(run('save_record', { ...existing, body: 'Edited' }).record.category, 'Emails')
  const updated = { ...existing, body: 'Edited', baseVersion: 2 }
  assert.equal(run('save_record', { ...updated, category: '' }).version, 3)
  assert.equal(run('get_record', { id }).category, undefined)
  assert.deepEqual(run('list_categories'), [])
  run('restore_record', { id, version: 1, baseVersion: 3 })
  assert.equal(brand.entries[0].category, 'Emails')
  assert.deepEqual(
    run('get_history', { id }).revisions.map((r: Args) => r.category),
    ['Emails', undefined, 'Emails', 'Emails'],
  )
  run('archive_record', { id, baseVersion: 4 })
  assert.deepEqual(run('list_categories'), [])
  assert.throws(() => run('get_record', { id }), { status: 404 })
})

test('lists active categories across sections by brand, with case-insensitive search and date filters', () => {
  const { run } = setup()
  const { id } = run('save_record', { ...record, category: 'Emails' })
  run('save_record', { ...record, title: 'Offer', section: 'goals', category: 'emails' })
  run('save_record', { ...record, category: 'Campaigns' })
  run('save_record', { ...record, id, baseVersion: 1, effectiveFrom: later, category: 'Follow-up' })
  assert.deepEqual(run('list_categories'), [
    { name: 'Campaigns', count: 1 },
    { name: 'Emails', count: 2 },
  ])
  assert.deepEqual(setup().run('list_categories'), [])
  assert.equal(run('list_categories', { at: later })[2].name, 'Follow-up')
  assert.equal(run('get_record', { id }).category, 'Emails')
  assert.equal(run('get_record', { id, at: later }).category, 'Follow-up')
  assert.equal(run('get_context').goals[0].category, 'emails')
  assert.equal(run('search', { category: '  EMAILS ' }).total, 2)
  assert.equal(run('search', { category: 'email' }).total, 0)
  assert.equal(run('search', { query: 'Email' }).total, 2)
  assert.equal(run('search', { query: 'Welcome', category: 'emails' }).results[0].id, id)
  assert.equal(run('search', { query: id, category: 'campaigns' }).total, 0)
  const future = run('search', { category: 'Follow-up' })
  assert.equal(future.total, 0)
  assert.equal(future.scheduled[0].category, 'Follow-up')
  assert.throws(() => run('search', {}), /query/)
  const brief = run('get_brief', { task: 'Write email' })
  assert.equal(brief.evidence[0].category, 'Emails')
  assert.deepEqual(brief.unmatchedTerms, [])
  assert.equal(brief.upcoming[0].category, 'Follow-up')
})

test('expired signals drop out of category counts and labels cannot supply missing facts', () => {
  const { run } = setup()
  const signal = {
    title: 'Observation',
    body: 'Interest increased',
    source: 'example',
    externalId: 's',
    expiresAt: later,
  }
  run('record_signal', { ...signal, category: 'Pricing' }, agent)
  assert.equal(run('record_signal', signal, agent).status, 'unchanged')
  assert.deepEqual(run('list_categories'), [{ name: 'Pricing', count: 1 }])
  assert.deepEqual(run('list_categories', { at: later }), [])
  const brief = run('get_brief', { task: 'Price' })
  assert.equal(brief.signals[0].category, 'Pricing')
  assert.ok(brief.gaps.some((gap: Args) => gap.required && gap.field === 'price'))
})

test('reviews, revisions and portable archives retain labels and pending clears without changing section policy', async () => {
  const { brand, run } = setup()
  const { id } = run('save_record', { ...record, category: 'Emails' })
  const propose = (category: string, baseVersion: number) =>
    run(
      'request_review',
      {
        title: 'Reorganize',
        body: 'Group by audience',
        record: JSON.stringify({ ...record, category, id, baseVersion }),
      },
      agent,
    )
  const review = propose(' Campaigns ', 1)
  assert.equal(review.previous.category, 'Emails')
  assert.equal(review.record.category, 'Campaigns')
  assert.deepEqual(run('list_categories'), [{ name: 'Emails', count: 1 }])
  run('edit_review', { id: review.id, version: 1, body: 'Revised' })
  run('decide_review', { id: review.id, version: 2, decision: 'approved' })
  assert.equal(run('get_record', { id }).category, 'Campaigns')
  propose('', 2)
  run('set_review_policy', { version: 0, library: 'blocked' })
  assert.throws(() => propose('Profile', 2), { status: 403 })

  const exportCopy = () => exportBrand(brand, async () => assert.fail('No files'))
  const archive = await exportCopy()
  assert.match(strFromU8(unzipSync(archive)['brand/book.md']), /library · Campaigns/)
  const copy = await importBrand(archive, 'other', async () => assert.fail('No files'))
  assert.equal(copy.entries[0].category, 'Campaigns')
  assert.equal(copy.entries[0].revisions[0].category, 'Emails')
  assert.equal(copy.reviews[0].revisions[0].record.category, 'Campaigns')
  assert.equal(copy.reviews[1].previous.category, 'Campaigns')
  assert.equal(copy.reviews[1].record.category, '')
  brand.entries[0].category = 'Unexpected'
  await assert.rejects(exportCopy(), /revision mismatch/)
})

test('MCP offers only sections and tags, including records with older labels', async (t) => {
  const { brand, run } = setup()
  const { id } = run('save_record', { ...record, category: 'Emails' })
  const app = new Hono()
  mountMcp(
    app,
    agentTools,
    async (_req, name, args) => run(name, args, agent),
    async () => {},
  )
  const client = new Client({ name: 'category-test', version: '1' })
  t.after(() => client.close())
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://brain.test/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer fixture' } },
      fetch: async (url, init) => app.request(new Request(url, init)),
    }),
  )
  const schemas = Object.fromEntries(
    (await client.listTools()).tools.map((tool) => [tool.name, tool.inputSchema]),
  )
  for (const name of ['save_record', 'search', 'record_signal']) {
    assert.ok(!('category' in schemas[name].properties!))
  }
  assert.ok(!schemas.list_categories)
  assert.equal((schemas.search.properties as Args).tag.maxLength, 61)
  const call = async (name: string, args: Args = {}) =>
    (await client.callTool({ name, arguments: { ...args, brandId: brand.id } })).structuredContent as Args
  assert.deepEqual((await call('list_tags')).result, [{ name: 'Emails', count: 1 }])
  assert.equal((await call('search', { tag: '#EMAILS' })).results[0].id, id)
  assert.deepEqual((await call('get_record', { id })).tags, ['Emails'])
})

test('Book labels are scoped to a brand, require human edit access and reject duplicates', () => {
  const { brand, run } = setup()
  const section = { kind: 'section', name: 'Campaigns / Q1' }
  const tag = { kind: 'tag', name: ' #launch day ' }
  assert.equal(agentTools.create_book_label, undefined)
  for (const actor of [agent, { ...owner, role: 'viewer' as const }]) {
    assert.throws(() => run('create_book_label', section, actor), { status: 403 })
  }
  for (const name of ['PROFILE', 'References', '  ', 'a\nb', 'x'.repeat(61)]) {
    assert.throws(() => run('create_book_label', { ...section, name }))
  }
  assert.throws(() => run('create_book_label', { ...tag, name: 'one,two' }))
  run('create_book_label', section, { ...owner, role: 'editor' })
  run('create_book_label', tag)
  assert.deepEqual(brand.settings.book, { sections: ['Campaigns / Q1'], tags: ['launch day'] })
  assert.throws(() => run('create_book_label', { ...tag, name: 'Launch Day' }), { status: 409 })
  run('save_record', { ...record, tags: ['#retail'] })
  assert.throws(() => run('create_book_label', { ...tag, name: 'Retail' }), { status: 409 })
  assert.ok(run('get_context').sections.includes('custom:Campaigns / Q1'))
  assert.throws(
    () => setup().run('save_record', { ...record, section: 'custom:Campaigns / Q1' }),
    /Invalid section/,
  )
})

test('custom sections accept records, enforce move policies and survive a portable round trip', async () => {
  const { brand, run } = setup()
  run('create_book_label', { kind: 'section', name: 'Launches' })
  run('create_book_label', { kind: 'section', name: 'Empty section' })
  run('create_book_label', { kind: 'tag', name: 'Unused tag' })
  const section = 'custom:Launches'
  const proposal = { ...record, section, tags: ['calendar'] }
  const review = run('request_review', { ...record, record: proposal }, agent)
  run('decide_review', { id: review.id, version: 1, decision: 'approved' })
  const id = brand.entries[0].id
  run('set_review_policy', { version: 0, [section]: 'blocked', library: 'activity' })
  assert.throws(
    () => run('request_review', { ...record, record: { ...record, id, baseVersion: 1 } }, agent),
    { status: 403 },
  )
  const zip = await exportBrand(brand, async () => assert.fail('No files'))
  const restored = await importBrand(zip, 'restored', async () => assert.fail('No files'))
  assert.deepEqual(restored.settings.book, brand.settings.book)
  assert.equal(restored.entries[0].section, section)
  assert.equal(restored.reviews[0].record.section, section)
  brand.settings.book.sections = []
  await assert.rejects(
    exportBrand(brand, async () => assert.fail('No files')),
    /Unknown (review|book) section/,
  )
})

test('tag search matches whole labels and tag names do not establish facts', () => {
  const { run } = setup()
  run('save_record', { ...record, tags: ['#Pricing', 'Launch', 'launch'] })
  assert.deepEqual(run('list_tags'), [
    { name: 'Launch', count: 1 },
    { name: 'Pricing', count: 1 },
  ])
  assert.equal(run('search', { tag: 'Price' }).total, 0)
  assert.equal(run('search', { tag: '#PRICING', query: 'Welcome' }).total, 1)
  assert.equal(run('search', { tag: 'launch', query: 'unrelated' }).total, 0)
  assert.ok(
    run('get_brief', { task: 'Price' }).gaps.some((gap: Args) => gap.required && gap.field === 'price'),
  )
})
