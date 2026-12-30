import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readReviewFilters, reviewPath } from '../src/web/reviewFilters'

test('default review links keep the original list and swipe URLs', () => {
  assert.deepEqual(readReviewFilters(new URLSearchParams(), false), {})
  assert.equal(reviewPath('studio'), '#/studio/reviews')
  assert.equal(reviewPath('studio', {}, true), '#/studio/reviews/swipe')
  assert.equal(reviewPath('studio', { module: 'search' }, false, 'abc'), '#/studio/reviews/abc?module=search')
  assert.equal(reviewPath('studio', { status: 'history', mine: '1' }), '#/studio/reviews?status=history')
})

test('search text with URL delimiters, spaces and Unicode round-trips as one query', () => {
  const q = 'Café + tea? #1&mine=1'
  const path = reviewPath('studio', { q })
  assert.equal(path, '#/studio/reviews?q=Caf%C3%A9+%2B+tea%3F+%231%26mine%3D1')
  assert.deepEqual(readReviewFilters(new URLSearchParams(path.split('?')[1]), false), { q })
})

test('module, For me and search survive opening swipe mode and returning to the list', () => {
  for (const module of ['brain', 'social', 'search']) {
    const query = 'module=' + module + '&mine=1&q=spring+sale'
    const filters = readReviewFilters(new URLSearchParams(query), false)
    assert.deepEqual(filters, { module, mine: '1', q: 'spring sale' })
    const swipe = reviewPath('studio', filters, true)
    assert.equal(swipe, '#/studio/reviews/swipe?' + query)
    const restored = readReviewFilters(new URLSearchParams(swipe.split('?')[1]), true)
    assert.deepEqual(restored, filters)
    assert.equal(reviewPath('studio', restored), '#/studio/reviews?' + query)
  }
})

test('For me applies only to pending decisions and swipe mode ignores other statuses', () => {
  for (const status of ['changes_requested', 'history', 'all']) {
    const params = new URLSearchParams({ status, mine: '1', module: 'social' })
    const filters = readReviewFilters(params, false)
    assert.deepEqual(filters, { status, module: 'social' })
    assert.equal(reviewPath('studio', filters), '#/studio/reviews?status=' + status + '&module=social')
    assert.equal(reviewPath('studio', filters, true), '#/studio/reviews/swipe?module=social')
    assert.deepEqual(readReviewFilters(params, true), { module: 'social', mine: '1' })
  }
})

test('invalid filters and unrelated parameters are dropped without losing valid search text', () => {
  const params = new URLSearchParams('status=unknown&module=other&mine=true&q=&extra=1')
  assert.deepEqual(readReviewFilters(params, false), {})
  params.set('q', 'launch')
  assert.deepEqual(readReviewFilters(params, true), { q: 'launch' })
})
