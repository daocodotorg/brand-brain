import assert from 'node:assert/strict'
import test from 'node:test'
import { empty } from '../src/domain/empty'
import type { Work } from '../src/domain/types'
import { agentRuns } from '../src/web/runStatus'

const now = '2026-11-01T00:00:00.000Z'
const baseline: Work = { id: 'one', title: 'Draft a post', status: 'open', version: 1 }

test('queue membership, targeted pickup and live claims are distinct', () => {
  const brand = empty('Studio')
  const run = (fields: Partial<Work>) => {
    brand.work = [{ ...baseline, ...fields }]
    return agentRuns(brand, now).runs[0].status
  }
  assert.equal(run({}).label, 'Unassigned')
  assert.match(run({ brief: true }).reason!, /connect/)
  brand.agents = [{ id: 'agent', name: 'Writer' }]
  assert.equal(run({ assigneeId: 'agent' }).label, 'Assigned')
  assert.equal(run({ brief: true, briefTargeted: true, assigneeId: null }).label, 'Needs an agent')
  const queued = run({ brief: true, assigneeId: 'agent' })
  assert.equal(queued.label, 'Queued')
  assert.equal(queued.holder, 'Writer')
  const claim = { status: 'claimed', claimantId: 'agent', claimantName: 'Writer', brief: true }
  assert.equal(run({ ...claim, expiresAt: '2026-11-01T00:01:00.000Z' }).label, 'Running')
  const expired = run({ ...claim, expiresAt: now })
  assert.equal(expired.label, 'Queued')
  assert.equal(expired.holder, undefined)
  assert.match(expired.reason!, /expired/)
  assert.equal(run({ brief: true, status: 'paused' }).label, 'Paused')
  assert.equal(run({ brief: true, status: 'completed', reviewSkipped: true }).reason, 'Review skipped')
  assert.equal(run({ media: { kind: 'image', format: 'square', referenceIds: [] } }).label, 'Needs an agent')
})
test('active runs exclude decisions and matching approvals, keep blocked work and honor module grants', () => {
  const brand = empty('Studio')
  brand.agents = [{ id: 'social', name: 'Social writer', briefModules: ['social'] }]
  brand.modules = { search: { id: 'search', version: 1 } }
  const task = {
    ...baseline,
    agentQueue: true,
    search: { installationId: 'search', simulated: true },
    output: 'Copy',
  }
  brand.work = [task]
  const run = () => agentRuns(brand, now).runs[0]
  assert.match(run().status.reason!, /connection changed/)
  brand.work[0].assigneeId = 'social'
  assert.equal(run().status.label, 'Blocked')
  brand.modules.search!.id = 'replacement'
  assert.equal(run().status.label, 'Blocked')
  assert.equal(run().recent, false)
  brand.reviews = [
    { title: task.title, version: 1, id: 'review', workId: task.id, status: 'waiting', body: 'Copy' },
  ]
  assert.equal(run().status.label, 'In review')
  assert.equal(run().recent, true)
  brand.reviews[0].status = 'approved'
  assert.equal(run().recent, true)
  task.output = 'Changed'
  assert.equal(run().status.label, 'Needs review')
  assert.equal(run().recent, false)
  brand.reviews = []
  brand.work = [
    { ...baseline, brief: true },
    { ...baseline, id: 'step', parentId: 'one', status: 'cancelled' },
  ]
  assert.match(run().status.reason!, /steps/)
  brand.work[1].status = 'completed'
  assert.equal(run().status.label, 'Queued')
  brand.work[0].dependsOn = ['missing']
  assert.match(run().status.reason!, /earlier work/)
})
