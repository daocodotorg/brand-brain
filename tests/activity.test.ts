import assert from 'node:assert/strict'
import { test } from 'node:test'
import { empty } from '../src/domain/empty'
import type { Actor } from '../src/domain/types'
import { activityLog, filterActivity, type ActivityFilters } from '../src/web/activityLog'

const person: Actor = { id: 'sam', name: 'Sam Rivera', kind: 'person', role: 'owner' }
const agent: Actor = { id: 'press', name: 'Press assistant', kind: 'agent', role: 'editor' }
const now = new Date(2026, 11, 29, 12)
const all: ActivityFilters = { query: '', days: 0, area: '', who: 'all' }
const event = (action: string, detail: string, actor = person, date = now) => ({
  id: crypto.randomUUID(),
  at: date.toISOString(),
  actor,
  action,
  detail,
})
const task = (id: string, title: string) => ({ id, title, status: 'open', version: 1 })

test('one row per event in log order, even for the same actor, time and title', () => {
  const brand = empty('Coffee')
  const title = 'Threads draft · Demo · Monthly tasting box v1'
  brand.work = [task('task', title)]
  brand.reviews = [{ id: 'review', title, status: 'waiting', version: 1 }]
  brand.events = [
    event('work.queue_agent', title),
    event('work.created', title),
    event('review.requested', title),
    event('work.created', title),
  ]
  const rows = activityLog(brand)
  assert.deepEqual(
    rows.map((r) => r.id),
    brand.events.map((e) => e.id),
  )
  assert.deepEqual(
    rows.map((r) => r.action),
    ['Queued for an agent', 'Created task', 'Requested review', 'Created task'],
  )
  assert.deepEqual(rows[0].target, { kind: 'work', id: 'task' })
  assert.deepEqual(rows[2].target, { kind: 'reviews', id: 'review' })
  assert.ok(rows.every((r) => r.subject === title))
})

test('links require a unique title, including prior names and duplicate files', () => {
  const brand = empty('Studio')
  brand.work = [task('a', 'Repeat'), task('b', 'Repeat')]
  brand.entries = [
    { id: 'a', section: 'profile', title: 'Current', version: 2, body: '', revisions: [{ title: 'Past' }] },
    { id: 'b', section: 'profile', title: 'Past', version: 1, body: '' },
  ]
  const file = { name: 'Logo.svg', key: 'storage-key', size: 15, type: 'image/svg+xml' }
  brand.assets = [
    { ...file, id: '1' },
    { ...file, id: '2' },
  ]
  brand.events = [
    event('work.complete', 'Repeat'),
    event('work.created', 'No longer available'),
    event('record.updated', 'Past (version 2)'),
    event('asset.uploaded', file.name),
    event('record.restored', 'Current (version 1 restored as version 3)'),
    event('module.configured', 'Social settings'),
  ]
  const rows = activityLog(brand)
  assert.ok(rows.slice(0, 4).every((r) => !r.target))
  assert.equal(rows[2].note, 'Version 2')
  assert.deepEqual(rows[4].target, { kind: 'record', id: 'a' })
  assert.equal(rows[4].note, 'Version 1 restored as version 3')
  assert.deepEqual(rows[5].target, { kind: 'settings', section: 'modules' })
})

test('comments, private messages and unrecognized payloads stay out of both display and search', () => {
  const brand = empty('Coffee')
  brand.work = [task('hidden', 'Direct message'), task('public', 'Tasting notes')]
  brand.messages = [{ to: 'another-agent', body: 'secret' }]
  const title = 'Launch: January'
  brand.reviews = [{ id: 'review', title, version: 2, status: 'approved', body: 'secret' }]
  brand.events = [
    event('review.approved', title + ': secret: comment'),
    event('message.sent', 'Direct message'),
    event('message.sent', 'Tasting notes'),
    event('message.sent', 'secret'),
    event('review.declined', 'Missing: secret comment'),
    event('review.policy_changed', 'secret'),
    event('work.created', '{"secret":"payload"}'),
    event('future.action', 'secret'),
  ]
  const rows = activityLog(brand)
  assert.equal(rows[0].subject, title)
  assert.deepEqual(rows[0].target, { kind: 'reviews', id: 'review' })
  assert.equal(rows[1].action, 'Sent direct message')
  assert.equal(rows[1].target, undefined)
  assert.deepEqual(rows[2].target, { kind: 'work', id: 'public' })
  assert.doesNotMatch(JSON.stringify(rows), /secret/)
  assert.deepEqual(filterActivity(rows, { ...all, query: 'secret' }, person, now), [])
  brand.reviews.push({ id: 'short', title: 'Launch', version: 1, status: 'waiting' })
  const [ambiguous] = activityLog(brand)
  assert.equal(ambiguous.target, undefined)
  assert.equal(ambiguous.subject, undefined)
})

test('search covers the full log and combines actor, area and local calendar filters', () => {
  const brand = empty('Coffee')
  const title =
    'AI visibility · Perplexity · Support the answer with a source · How does the first coffee delivery work?'
  brand.events = [
    ...Array.from({ length: 45 }, () => event('work.created', 'Other')),
    event('work.checkpoint', title, agent, new Date(2026, 11, 29, 0)),
    event('review.requested', title, agent, new Date(2026, 11, 28, 23, 59, 59)),
    event('work.created', title, person, new Date(2026, 11, 23, 0)),
    event('work.created', title, { ...agent, id: 'former' }, new Date(2026, 11, 22, 23, 59, 59)),
  ]
  const rows = activityLog(brand)
  const find = (options: Partial<ActivityFilters>) =>
    filterActivity(rows, { ...all, query: 'delivery', ...options }, person, now).map((r) => r.action)
  assert.equal(find({ query: 'work Other' }).length, 45)
  assert.deepEqual(find({ who: 'agent', days: 1 }), ['Saved progress'])
  assert.deepEqual(find({ agent: 'press', area: 'Reviews' }), ['Requested review'])
  assert.deepEqual(find({ query: '  DElivery  press Saved ' }), ['Saved progress'])
  assert.deepEqual(find({ query: 'You coffee rivera', days: 7 }), ['Created task'])
  assert.deepEqual(find({ area: 'Agent runs', days: 7 }), ['Saved progress', 'Created task'])
  assert.deepEqual(find({ who: 'agent', agent: 'former' }), ['Created task'])
})

test('review, schedule and playbook details expose only structured context', () => {
  const brand = empty('Coffee')
  const title = 'Threads draft · Tasting box'
  brand.reviews = [{ id: 'r', title, version: 1, status: 'waiting' }]
  brand.playbooks = [
    { recordType: 'playbook', id: 'p', versions: [{ title: 'January', version: 2, body: 'secret' }] },
    { recordType: 'run', playbookId: 'p', title: 'January', playbookVersion: 2, context: 'secret' },
  ]
  brand.events = [
    event('review.stage', title + ' · Copy · 1 of 2 approvals'),
    event(
      'social.schedule_changed',
      title + ' · 2026-12-30T16:00:00.000Z · Review by 2026-12-30T10:00:00.000Z',
    ),
    event('review.automatic', 'Profile: applied under the "activity" rule, policy version 4'),
    event('review.policy_changed', 'Default ask; profile notify; decided by owner or editor, approvals 2'),
    event('start_workflow', 'January v2'),
  ]
  const rows = activityLog(brand)
  assert.equal(rows[0].note, 'Copy · 1 of 2 approvals')
  for (const row of rows.slice(0, 2)) {
    assert.equal(row.subject, title)
    assert.deepEqual(row.target, { kind: 'reviews', id: 'r' })
  }
  assert.match(rows[1].note!, /^Planned for .* · Review by /)
  assert.equal(rows[2].note, 'Activity only · Policy version 4')
  assert.match(rows[3].note!, /Ask first by default · 2 approvals required/)
  assert.equal(rows[4].note, 'Version 2')
  assert.deepEqual(rows[4].target, { kind: 'playbooks', id: 'p' })
  assert.doesNotMatch(JSON.stringify(rows), /secret/)
})
