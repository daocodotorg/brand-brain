import { test } from 'node:test'
import assert from 'node:assert/strict'
import { library, playbookTools as t } from '../src/domain/playbooks'
import type { Actor, Brand, Context } from '../src/domain/types'

function context(actor: Partial<Actor> = {}): Context {
  const brand: Brand = {
    id: 'b',
    name: 'B',
    version: 1,
    createdAt: '2026-01-01',
    entries: [],
    work: [],
    reviews: [],
    messages: [],
    playbooks: [],
    events: [],
    assets: [],
    agents: [],
    settings: {},
  }
  return {
    brand,
    actor: { id: 'u', name: 'U', kind: 'person', role: 'owner', ...actor },
    now: '2026-12-28T00:00:00Z',
    event: () => {},
  }
}
const call = (ctx: Context, name: string, args: Record<string, any> = {}) => t[name]!.run(ctx, args)
const draft = { kind: 'workflow', title: 'Mine', summary: 's', body: 'b', steps: ['one', 'two'] }

test('library ships methods, skills and workflows, and reads do not write', () => {
  const ctx = context()
  for (const kind of ['method', 'skill', 'workflow'])
    assert.ok(call(ctx, 'search_playbooks', { kind }).length >= 3)
  assert.equal(new Set(library.map((p) => p.id)).size, library.length)
  assert.match(
    call(ctx, 'read_playbook', { id: 'lib-skill-trend' }).skillMd,
    /^---\nname: evaluate-a-trend\n/,
  )
  assert.equal(ctx.brand.playbooks.length, 0)
})

test('versions are kept, conflicts rejected, library immutable', () => {
  const ctx = context()
  const p = call(ctx, 'save_playbook', draft)
  call(ctx, 'save_playbook', { id: p.id, baseVersion: 1, title: 'Mine 2' })
  assert.throws(() => call(ctx, 'save_playbook', { id: p.id, baseVersion: 1, title: 'stale' }), /conflict/)
  assert.equal(call(ctx, 'read_playbook', { id: p.id, version: 1 }).title, 'Mine')
  assert.throws(
    () => call(ctx, 'save_playbook', { ...draft, id: 'lib-wf-trend', baseVersion: 1 }),
    /immutable/,
  )
  assert.equal(call(ctx, 'save_playbook', { ...draft, forkOf: 'lib-wf-trend' }).forkOf.id, 'lib-wf-trend')
})

test('publishing needs a person and viewers cannot write', () => {
  const agent = context({ kind: 'agent' })
  const p = call(agent, 'save_playbook', draft)
  assert.throws(() => call(agent, 'publish_playbook', { id: p.id, version: 1 }), /person/)
  assert.throws(() => call(context({ role: 'viewer' }), 'save_playbook', draft), /Viewers/)
})

test('start_workflow pins the published version and creates work per step', () => {
  const ctx = context()
  const p = call(ctx, 'save_playbook', draft)
  assert.throws(() => call(ctx, 'start_workflow', { id: p.id, context: 'c' }), /Publish/)
  call(ctx, 'publish_playbook', { id: p.id, version: 1 })
  call(ctx, 'save_playbook', { id: p.id, baseVersion: 1, steps: ['changed'] })
  const run = call(ctx, 'start_workflow', { id: p.id, context: 'c' })
  assert.equal(run.playbookVersion, 1)
  assert.equal(ctx.brand.work.length, 2)
  assert.deepEqual(ctx.brand.work.find((w) => w.id === run.steps[1].workId)!.dependsOn, [run.steps[0].workId])
  assert.deepEqual(
    call(ctx, 'get_workflow', { id: run.id }).steps.map((s: any) => s.ready),
    [true, false],
  )
  ctx.brand.work.find((w) => w.id === run.steps[0].workId)!.status = 'completed'
  assert.deepEqual(
    call(ctx, 'get_workflow', { id: run.id }).steps.map((s: any) => s.ready),
    [false, true],
  )
})
