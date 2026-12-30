import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '../src/domain/empty'
import type { Actor, Brand, Review, Work } from '../src/domain/types'
import { pickupAgents, sendBlocker, workLead } from '../src/web/workRouting'

const actor: Actor = { id: 'writer', name: 'Alex', kind: 'person', role: 'editor' }
const owner: Actor = { ...actor, id: 'admin', role: 'owner' }
const task: Work = { id: 'one', title: 'Prepare an email', version: 1, status: 'open', createdBy: actor.id }
const now = '2026-11-01T00:00:00.000Z'

test('only an owner or human lead can send unassigned, ready work to a new agent', () => {
  const brand = empty('Studio')
  const blocked = (overrides: Partial<Work>, person: Actor = actor) =>
    sendBlocker(brand, person, { ...task, ...overrides }, undefined, now)
  assert.equal(blocked({}), undefined)
  assert.equal(blocked({}, owner), undefined)
  const denied: Actor[] = [
    { ...actor, id: 'other' },
    { ...actor, kind: 'agent' },
    { ...actor, role: 'viewer' },
  ]
  for (const person of denied) assert.ok(blocked({}, person))
  assert.ok(blocked({ parentId: 'parent' }))
  assert.ok(blocked({ media: { kind: 'image', format: 'square', referenceIds: [] } }))
  assert.ok(blocked({ dependsOn: ['missing'] }))
  assert.ok(blocked({ offer: { expiresAt: '2027-01-01T00:00:00.000Z' } }))
  assert.ok(blocked({ status: 'claimed', claimantId: 'other', expiresAt: '2027-01-01T00:00:00.000Z' }))
  assert.equal(blocked({ status: 'claimed', claimantId: 'other', expiresAt: now }), undefined)
  for (const status of ['paused', 'completed', 'cancelled']) assert.ok(blocked({ status }))
  assert.ok(blocked({ brief: true }))
  assert.ok(blocked({ brief: true, briefTargeted: true, assigneeId: null }))
  assert.ok(blocked({ assigneeId: 'private' }))
  const child = { ...task, id: 'child', parentId: task.id, createdBy: 'other' }
  brand.work.push(task, child)
  assert.ok(workLead(brand, actor, child, now))
  assert.ok(blocked({}))
  child.status = 'completed'
  assert.equal(blocked({}), undefined)
})

test('archive data grants no module pickup and keeps approved drafts out of the queue', () => {
  const brand = empty('Studio')
  brand.modules = { social: { id: 'current', version: 1 } }
  const post = { ...task, social: true, output: 'Copy' }
  const review: Review = {
    ...task,
    id: 'review',
    workId: task.id,
    social: { installationId: 'current', platform: 'threads' },
    body: post.output,
    status: 'changes_requested',
  }
  brand.reviews.push(review)
  const blocked = () => sendBlocker(brand, actor, post, review, now)
  const agents: Brand['agents'] = [
    { id: 'all', name: 'All' },
    { id: 'wrong', name: 'Search', briefModules: ['search'] },
    { id: 'limited', name: 'No briefs', briefs: false },
    { id: 'social', name: 'Social', briefModules: ['social'] },
  ]
  assert.ok(blocked())
  assert.deepEqual(pickupAgents(brand, agents, post, review), [])
  assert.ok(sendBlocker(brand, actor, { ...post, agentQueue: true }, review, now))
  review.status = 'waiting'
  assert.ok(blocked())
  review.status = 'approved'
  assert.ok(blocked())
  post.output = 'Edited'
  assert.ok(blocked())
  review.status = 'changes_requested'
  brand.modules.social = { id: 'reconnected', version: 2 }
  assert.ok(blocked())
  assert.deepEqual(pickupAgents(brand, agents, post, review), [])
})
