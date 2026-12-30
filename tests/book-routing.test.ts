import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBookFilters } from '../src/web/shared'
import { recordTags } from '../src/web/recordTags'

test('legacy Book links select a tag and preserve document and source filters', () => {
  const params = new URLSearchParams({
    category: ' #Spring / Q1 ',
    document: 'Brand book',
    source: 'https://example.test/post?id=3&v=4',
  })
  const filters = readBookFilters(params)
  assert.deepEqual(filters, {
    tag: 'Spring / Q1',
    document: 'Brand book',
    source: 'https://example.test/post?id=3&v=4',
  })
  const canonical = new URLSearchParams(filters)
  assert.equal(canonical.has('category'), false)
  assert.deepEqual(readBookFilters(canonical), filters)
})

test('an explicit tag takes precedence in older links that included both filters', () => {
  assert.deepEqual(readBookFilters(new URLSearchParams('category=Emails&tag=Fall+sale')), {
    tag: 'Fall sale',
  })
  assert.deepEqual(readBookFilters(new URLSearchParams('category=Emails&tag=')), { tag: 'Emails' })
  assert.deepEqual(readBookFilters(new URLSearchParams('category=+#&unrelated=skip')), {})
})

test('search and filters count each record once even when its older label duplicates a tag', () => {
  const records = [
    { category: 'Emails', tags: ['#emails', 'Spring'] },
    { category: 'EMAILS' },
    { tags: ['Spring', '#spring'] },
  ]
  assert.deepEqual(recordTags(records, ['Emails', 'Winter']), [
    { name: 'Emails', count: 2 },
    { name: 'Spring', count: 2 },
    { name: 'Winter', count: 0 },
  ])
})
