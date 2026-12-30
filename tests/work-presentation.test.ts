import assert from 'node:assert/strict'
import test from 'node:test'
import type { Review, Work } from '../src/domain/types'
import { draftSummary, publicationStatus, reviewState } from '../src/web/workPresentation'

const task: Work = { id: 't', title: 'Threads draft · Demo', status: 'open', version: 1 }
const review: Review = {
  ...task,
  id: 'r',
  status: 'approved',
  social: { platform: 'threads' },
  body: 'First draft',
}

test('Imported work uses only its archived title', () => {
  assert.equal(draftSummary(task), undefined)
  assert.deepEqual(draftSummary({ ...task, social: true, output: 'draft text' }, review), {
    title: task.title,
    category: 'Imported work',
  })
})

test('Review status belongs to the matching draft and leaves claimed or closed task status intact', () => {
  const saved = { ...task, social: true, output: review.body }
  assert.equal(reviewState(saved, review, 'open'), 'Draft approved')
  assert.equal(reviewState({ ...saved, output: 'Changed' }, review, 'open'), 'Needs review')
  for (const status of ['claimed', 'paused', 'completed', 'cancelled']) {
    assert.equal(reviewState(saved, review, status), undefined)
  }
  assert.equal(reviewState(task, { ...review, social: undefined, status: 'waiting' }, 'open'), 'In review')
})

test('Older visibility tasks retain the full question and fallback title without a baseline', () => {
  const search = { visibility: true, simulated: false }
  const title = 'AI visibility · Perplexity · Verify the cited answer · Coffee · Which roast?'
  assert.equal(draftSummary({ ...task, search, title })?.title, title)
  assert.equal(draftSummary({ ...task, search, title: 'Check the answer' })?.title, 'Check the answer')
})

test('skipping a review is distinct from signing a draft', () => {
  assert.equal(reviewState({ ...task, reviewSkipped: true }, undefined, 'completed'), 'Review skipped')
  assert.equal(reviewState({ ...task, reviewSkipped: true }, undefined, 'open'), undefined)
})

test('Work distinguishes scheduled posts from reported publication on the live account', () => {
  const entry = { providerId: 'post1', destination: 'Buffer @coffee', at: '2026-12-29T15:00:00Z' }
  assert.match(
    publicationStatus({ ...entry, status: 'scheduled' }),
    /^Scheduled · Buffer @coffee · .+ · Reported by agent$/,
  )
  assert.match(
    publicationStatus({ ...entry, status: 'published' }),
    /^Published · Buffer @coffee · .+ · Reported by agent$/,
  )
})
