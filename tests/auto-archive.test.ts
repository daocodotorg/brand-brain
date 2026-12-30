import assert from 'node:assert/strict'
import { test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import {
  currentRecords,
  isArchived,
  resolveRecord,
  saveRecord,
  scheduledChanges,
} from '../src/domain/knowledge'
import { reviewView } from '../src/domain/reviews'
import type { Actor, Args } from '../src/domain/types'
import { exportBrand, importBrand } from '../src/server/archive'
import { empty } from '../src/server/db'
import { agentTools, context, tools } from '../src/server/tools'

const owner: Actor = { id: 'owner', name: 'Owner', kind: 'person', role: 'owner' }
const editor: Actor = { id: 'editor', name: 'Editor', kind: 'person', role: 'editor' }
const agent: Actor = { ...editor, id: 'agent', kind: 'agent' }
const viewer: Actor = { ...editor, role: 'viewer' }
const start = '2025-01-01T12:00:00.000Z'
const edit = '2025-01-02T12:00:00.000Z'
const cutoff = '2025-01-03T12:00:00.000Z'
const after = '2025-01-04T12:00:00.000Z'
const later = '2025-01-05T12:00:00.000Z'
const record = {
  section: 'goals',
  title: 'Launch',
  body: 'Introduce the spring collection.',
  tags: ['Seasonal'],
}
function fixture() {
  const brand = empty('Studio')
  const ctx = (now = start, actor = owner) => ({ ...context(brand, actor, [owner, editor]), now })
  const run = (name: string, args: Args = {}, now = start, actor = owner) =>
    tools[name].run(ctx(now, actor), args)
  return { brand, run, ctx }
}

test('the cutoff hides current data for people and agents without writing or deleting history', () => {
  const { brand, run } = fixture()
  const { id, record: saved } = run('save_record', { ...record, archiveAt: '2025-01-03T13:00:00+01:00' })
  const entry = brand.entries[0]
  assert.equal(saved.archiveAt, cutoff)
  assert.equal(entry.archiveAt, cutoff)
  const before = structuredClone(brand)
  assert.equal(isArchived(entry, '2025-01-03T11:59:59.999Z'), false)
  assert.equal(isArchived(entry, cutoff), true)
  assert.equal(run('get_brief', { task: 'Launch' }, edit, agent).goals[0].archiveAt, cutoff)
  for (const actor of [owner, agent]) {
    assert.deepEqual(run('get_context', {}, cutoff, actor).goals, [])
    assert.deepEqual(run('list_tags', {}, cutoff, actor), [])
    assert.deepEqual(run('search', { query: 'Launch' }, cutoff, actor).results, [])
    assert.deepEqual(run('get_brief', { task: 'Launch', at: cutoff }, edit, actor).goals, [])
    assert.throws(() => run('get_record', { id }, cutoff, actor), { status: 404 })
    assert.equal(run('get_record', { id, at: edit }, after, actor).body, record.body)
  }
  const history = run('get_history', { id }, cutoff)
  assert.equal(history.archived, true)
  assert.equal(history.currentVersion, null)
  assert.equal(history.revisions[0].archiveAt, cutoff)
  assert.equal(run('archive_record', { id, baseVersion: 1 }, after).status, 'unchanged')
  assert.throws(() => run('save_record', { ...record, id, baseVersion: 1, archiveAt: '' }, cutoff), {
    status: 409,
  })
  assert.deepEqual(brand, before)
})

test('changing or clearing the schedule is versioned and honors the knowledge cutoff', () => {
  const { brand, run } = fixture()
  const { id } = run('save_record', record)
  const change = { ...record, id, baseVersion: 1, archiveAt: cutoff }
  assert.equal(run('save_record', change, edit).version, 2)
  assert.equal(run('save_record', { ...change, baseVersion: 2 }, edit).status, 'unchanged')
  assert.throws(() => run('save_record', { ...change, archiveAt: '' }, edit), { status: 409 })
  const text = { ...record, body: 'Spring campaign', id, baseVersion: 2 }
  assert.equal(run('save_record', text, edit).record.archiveAt, cutoff)
  assert.equal(resolveRecord(brand.entries[0], after, start)?.body, record.body)
  assert.equal(resolveRecord(brand.entries[0], after, edit), undefined)
  const cleared = run('save_record', { ...text, baseVersion: 3, archiveAt: '' }, '2025-01-02T13:00:00.000Z')
  assert.equal(cleared.version, 4)
  assert.equal(cleared.record.archiveAt, undefined)
  assert.equal(resolveRecord(brand.entries[0], after, edit), undefined)
  assert.equal(resolveRecord(brand.entries[0], after)?.body, text.body)
})

test('an old scheduled change cannot revive a record, and restoration preserves the archived interval', () => {
  const { brand, run } = fixture()
  const { id } = run('save_record', record)
  run('save_record', { ...record, id, baseVersion: 1, body: 'Future launch', effectiveFrom: later })
  run('save_record', { ...record, id, baseVersion: 2, effectiveFrom: edit, archiveAt: cutoff }, edit)
  const entry = brand.entries[0]
  assert.deepEqual(scheduledChanges(entry, edit), [])
  assert.deepEqual(run('get_brief', { task: 'Launch' }, edit).upcoming, [])
  assert.deepEqual(run('search', { query: 'Launch' }, edit).scheduled, [])
  assert.deepEqual(currentRecords(brand, later), [])
  const restore = { id, baseVersion: 3, version: 3 }
  assert.throws(() => run('restore_record', restore, edit), /already the latest/)
  assert.throws(() => run('restore_record', restore, after, agent), { status: 403 })
  const restored = run('restore_record', restore, after)
  assert.equal(restored.version, 4)
  assert.equal(restored.record.archiveAt, undefined)
  assert.equal(resolveRecord(entry, cutoff, after), undefined)
  assert.equal(resolveRecord(entry, later)?.body, record.body)
  assert.equal(isArchived(entry, after), false)
  assert.equal(entry.revisions[2].archiveAt, cutoff)
})

test('schedules require a future timestamp after the start and must respect record locks', () => {
  const { run, brand } = fixture()
  for (const archiveAt of [null, 1, 'bad', '2025-02-30', '2025-01-04T00:00', start, edit]) {
    assert.throws(() => run('save_record', { ...record, effectiveFrom: edit, archiveAt }), /archiveAt/)
  }
  assert.equal(brand.entries.length, 0)
  const { id } = run('save_record', { ...record, archiveAt: cutoff })
  const editArgs = { ...record, id, baseVersion: 1 }
  assert.throws(() => run('save_record', { ...editArgs, effectiveFrom: later }), /archiveAt/)
  run('set_record_lock', { id, baseVersion: 1, locked: true })
  assert.throws(() => run('save_record', { ...editArgs, archiveAt: '' }, edit, editor), { status: 403 })
  assert.throws(() => run('restore_record', { id, baseVersion: 1, version: 1 }, after, editor), {
    status: 403,
  })
  assert.equal(run('restore_record', { id, baseVersion: 1, version: 1 }, after).record.locked, true)
})

test('agents cannot change schedules or create sections and proposals cannot be approved after cutoff', () => {
  const { ctx, run, brand } = fixture()
  const { id } = run('save_record', { ...record, archiveAt: cutoff })
  const proposal = { ...record, id, baseVersion: 1, body: 'Revised launch' }
  for (const field of [{ archiveAt: '' }, { archiveAt: later }, { newSection: 'Seasons' }]) {
    assert.throws(() => saveRecord(ctx(edit, agent), { ...proposal, ...field }), { status: 403 })
    assert.throws(
      () =>
        run(
          'request_review',
          { ...proposal, record: JSON.stringify({ ...proposal, ...field }) },
          edit,
          agent,
        ),
      { status: 403 },
    )
  }
  assert.ok(agentTools.save_record.required?.includes('section'))
  assert.equal(agentTools.save_record.fields.archiveAt, undefined)
  assert.equal(agentTools.save_record.fields.newSection, undefined)
  const request = { ...record, record: proposal }
  const review = run('request_review', request, edit, agent)
  assert.equal(reviewView(ctx(edit), review).approvalProgress?.canApprove, true)
  assert.equal(reviewView(ctx(cutoff), review).approvalProgress?.canApprove, false)
  assert.deepEqual(run('get_brief', { task: 'Launch' }, cutoff, agent).pendingChanges, [])
  assert.throws(() => run('decide_review', { id: review.id, version: 1, decision: 'approved' }, cutoff), {
    status: 409,
  })
  assert.throws(() => run('request_review', request, cutoff, agent), { status: 409 })
  assert.equal(brand.entries[0].version, 1)
})

test('an agent edit preserves the deadline and retrying a signal cannot retrieve an archived entry', () => {
  const { run, brand } = fixture()
  const { id } = run('save_record', { ...record, archiveAt: cutoff })
  const proposal = { ...record, id, baseVersion: 1, body: 'Agent revision' }
  const request = run('request_review', { ...record, record: proposal }, edit, agent)
  run('decide_review', { id: request.id, version: 1, decision: 'approved' }, edit)
  assert.equal(run('get_record', { id }, edit).archiveAt, cutoff)
  const signal = { title: 'Launch', body: 'Increased interest', source: 'Research', externalId: 's' }
  const saved = run('record_signal', signal, edit, agent)
  run(
    'save_record',
    { ...signal, section: 'learnings', id: saved.id, baseVersion: 1, archiveAt: cutoff },
    edit,
  )
  assert.throws(() => run('record_signal', signal, cutoff, agent), { status: 409 })
  assert.deepEqual(currentRecords(brand, cutoff), [])
})

test('removing an archive date keeps previously scheduled content in place', () => {
  const { run, brand } = fixture()
  const { id } = run('save_record', record)
  run('save_record', { ...record, id, baseVersion: 1, body: 'Future launch', effectiveFrom: later })
  run('save_record', { ...record, id, baseVersion: 2, effectiveFrom: edit, archiveAt: cutoff }, edit)
  const clearAt = '2025-01-02T18:00:00.000Z'
  run('save_record', { ...record, id, baseVersion: 3, archiveAt: '' }, clearAt)
  assert.deepEqual(scheduledChanges(brand.entries[0], edit, edit), [])
  assert.equal(scheduledChanges(brand.entries[0], clearAt).length, 1)
  assert.equal(resolveRecord(brand.entries[0], later)?.body, 'Future launch')
})

test('inline sections and the record save succeed or fail together', () => {
  const { run, brand } = fixture()
  const create = { newSection: ' Spring offers ', title: 'Sale', body: 'Until the weekend.' }
  for (const actor of [agent, viewer])
    assert.throws(() => run('save_record', create, start, actor), { status: 403 })
  for (const invalid of [{ body: '' }, { archiveAt: start }, { newSection: 'Profile' }])
    assert.throws(() => run('save_record', { ...create, ...invalid }))
  assert.deepEqual(brand.settings, {})
  assert.equal(brand.events.length, 0)
  const { id, record: saved } = run('save_record', create, start, editor)
  assert.equal(saved.section, 'custom:Spring offers')
  assert.deepEqual(brand.settings.book.sections, ['Spring offers'])
  assert.equal(brand.events.length, 2)
  assert.throws(() => run('save_record', { ...create, newSection: 'SPRING OFFERS' }), { status: 409 })
  const move = { ...create, newSection: 'Autumn', id, baseVersion: 1 }
  assert.throws(() => run('save_record', { ...move, baseVersion: 0 }), { status: 409 })
  assert.equal(run('save_record', move, edit).record.section, 'custom:Autumn')
  assert.deepEqual(brand.settings.book.sections, ['Spring offers', 'Autumn'])
})

test('a portable archive keeps auto-archive dates and custom sections, omitting expired text from the book', async () => {
  const { run, brand } = fixture()
  run('save_record', { ...record, archiveAt: cutoff, newSection: 'Spring offers' })
  const zip = await exportBrand(brand, async () => assert.fail())
  assert.ok(!strFromU8(unzipSync(zip)['brand/book.md']).includes(record.body))
  const copy = await importBrand(zip, 'restored', async () => assert.fail())
  const entry = copy.entries[0]
  assert.equal(entry.section, 'custom:Spring offers')
  assert.equal(entry.archiveAt, cutoff)
  assert.equal(entry.revisions[0].archiveAt, cutoff)
  assert.equal(isArchived(entry, after), true)
  assert.equal(resolveRecord(entry, edit)?.body, record.body)
  entry.archiveAt = later
  await assert.rejects(
    exportBrand(copy, async () => assert.fail()),
    /revision mismatch/,
  )
  entry.archiveAt = entry.revisions[0].archiveAt = start
  await assert.rejects(
    exportBrand(copy, async () => assert.fail()),
    /Invalid auto-archive/,
  )
})
