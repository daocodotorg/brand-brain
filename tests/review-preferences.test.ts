import test from 'node:test'
import assert from 'node:assert/strict'
import { empty } from '../src/domain/empty'
import { reviewChange } from '../src/domain/reviewPreferences'
import { context, tools } from '../src/server/catalog'
import type { Actor } from '../src/domain/types'

const owner: Actor = { id: 'owner', name: 'Alex', role: 'owner', kind: 'person' }
const agent: Actor = { id: 'writer', name: 'Agent', role: 'editor', kind: 'agent' }
function studio() {
  const brand = empty('Studio')
  const settings = context(brand, owner, [owner])
  const ctx = {
    ...context(brand, agent, settings.reviewers),
    agentOwnerId: owner.id,
    publicOrigin: 'https://brain.example',
  }
  const prepare = (change: string, to: string, extras = {}) => {
    const before = structuredClone(brand)
    const result = tools.prepare_review_settings.run(ctx, { change, to, ...extras })
    assert.deepEqual(brand, before)
    assert.equal(result.applied, false)
    return result.confirmationUrl.split('?')[1] as string
  }
  function apply(query: string) {
    const edit = reviewChange(brand, owner, query)
    return tools[edit.tool].run(settings, edit.args)
  }
  return { brand, settings, prepare, apply, read: () => tools.get_review_settings.run(ctx, {}) }
}

test('personal links can set, retain or remove a reason without changing any other preference', () => {
  const { brand, prepare, apply, read } = studio()
  const reason = 'Check links & claims? #launch'
  const query = prepare('personal', 'require', { reason })
  assert.equal(read().personalReason, undefined)
  assert.equal(new URLSearchParams(query).get('reason'), reason)
  assert.match(reviewChange(brand, owner, query).after, /Check links & claims/)
  assert.throws(() => apply(query + '&reason=other'))
  assert.equal(apply(query).reason, reason)
  assert.equal(read().personalReason, reason)
  const next = prepare('personal', 'skip')
  assert.equal(new URLSearchParams(next).has('reason'), false)
  assert.equal(apply(next).reason, reason)
  assert.equal(apply(prepare('personal', 'skip', { reason: 'For the team' })).reason, 'For the team')
  assert.equal(apply(prepare('personal', 'skip', { reason: '' })).reason, undefined)
  assert.throws(() => prepare('personal', 'default', { reason }))
  assert.throws(() => prepare('personal', 'require', { reason: 'x'.repeat(241) }))
  assert.throws(() => prepare('personal', 'require', { reason: 'Line 1\nLine 2' }))
  assert.throws(() => prepare('book', 'notify', { reason }))
  assert.throws(() => prepare('personal', 'require', { recordId: 'wrong-setting' }))
})

test('fixed counts use eligible humans, carry numbers into the policy and recheck eligibility', () => {
  const { brand, settings, prepare, apply, read } = studio()
  settings.reviewers!.push({ ...owner, id: 'editor', role: 'editor' }, agent, {
    ...owner,
    id: 'viewer',
    role: 'viewer',
  })
  assert.deepEqual(read().approvalCounts, { owners: 1, editors: 1, eligible: 2 })
  brand.approvalCounts = { owners: 1, editors: 1 }
  for (const invalid of ['3', '1', '0', '-2', '2.0', '2e0', '02', '0x2', 'two'])
    assert.throws(() => prepare('approvals', invalid))
  const query = prepare('approvals', '2')
  const edit = reviewChange(brand, owner, query)
  assert.match(edit.impact, /Locked records will need 2 owners/)
  assert.deepEqual(edit.args, { version: 0, approvals: 2 })
  assert.equal(read().approvals, 'one')
  brand.approvalCounts.editors = 0
  assert.throws(() => apply(query))
  brand.approvalCounts.editors = 1
  assert.equal(apply(query).approvals, 2)
  assert.throws(() => prepare('approver', 'owner'))
  assert.equal(apply(prepare('approvals', 'one')).approvals, 'one')
  apply(prepare('approver', 'owner'))
  assert.equal(read().approvalCounts.eligible, 1)
  assert.throws(() => prepare('approvals', '2'))
})

test('lock confirmations bind both the content and the lock even after a lock/unlock cycle', () => {
  const { brand, settings, prepare, apply } = studio()
  const record = { section: 'profile', title: 'Store hours', body: 'Monday' }
  const { id } = tools.save_record.run(settings, record)
  const request = (to: string) => prepare('lock', to, { recordId: id })
  assert.throws(() => prepare('lock', 'on'))
  assert.throws(() => prepare('lock', 'on', { recordId: 'unknown' }))
  const query = request('on')
  const edit = reviewChange(brand, owner, query)
  assert.match(edit.title, /Store hours/)
  assert.equal(edit.tool, 'set_record_lock')
  assert.equal(brand.entries[0].locked, false)
  assert.throws(() => reviewChange(brand, { ...owner, role: 'editor' }, query), { status: 403 })
  assert.throws(() => apply(query + '&recordId=other'))
  apply(query)
  assert.equal(brand.entries[0].locked, true)
  apply(request('off'))
  assert.equal(brand.entries[0].version, 1)
  assert.throws(() => apply(query), { status: 409 })
  assert.throws(() => tools.set_record_lock.run(settings, edit.args), { status: 409 })
  const prior = request('on')
  tools.save_record.run(settings, { ...record, id, baseVersion: 1, body: 'Tuesday' })
  assert.throws(() => apply(prior), { status: 409 })
  assert.equal(brand.entries[0].locked, false)
})

test('review links propose one valid, versioned setting for the connecting person', () => {
  const { brand, prepare, apply } = studio()
  const query = prepare('section:goals', 'blocked')
  for (const input of [
    query + '&to=activity',
    query + '&other=book',
    query.replace('to=blocked', 'to=unknown'),
  ])
    assert.throws(() => reviewChange(brand, owner, input))
  for (const actor of [agent, { ...owner, id: 'other' }, { ...owner, role: 'editor' as const }])
    assert.throws(() => reviewChange(brand, actor, query), { status: 403 })
  assert.throws(() => prepare('book', '__proto__'))
  assert.throws(() => prepare('section:invented', 'ask'))
  const stale = prepare('book', 'notify')
  assert.equal(apply(query).sections.goals, 'blocked')
  assert.throws(() => apply(stale), { status: 409 })
  assert.equal(apply(prepare('book', 'activity')).sections.goals, 'blocked')
  assert.equal(apply(prepare('approver', 'owner')).approver, 'owner')
  assert.equal(apply(prepare('approvals', 'all')).approvals, 'all')
  assert.deepEqual(apply(prepare('section:goals', 'inherit')).sections, {})
  const personal = prepare('personal', 'require')
  assert.equal(reviewChange(brand, { ...owner, role: 'editor' }, personal).tool, 'set_personal_review')
  assert.throws(() => reviewChange(brand, { ...owner, role: 'viewer' }, personal), { status: 403 })
  assert.equal(apply(personal).mode, 'require')
})

test('Book previews explain current blocks and the effect of YOLO on saved rules', () => {
  const { brand, apply, prepare } = studio()
  apply(prepare('yolo', 'on'))
  assert.match(reviewChange(brand, owner, prepare('book', 'notify')).impact, /YOLO mode/)
  const block = reviewChange(brand, owner, prepare('section:goals', 'blocked'))
  assert.match(block.impact, /can no longer be approved/)
  assert.match(block.impact, /Blocks and locks stay in force/)
})
