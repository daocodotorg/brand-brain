import assert from 'node:assert/strict'
import { test } from 'node:test'
import { empty } from '../src/domain/empty'
import { finishMediaTask, requireMediaTask } from '../src/domain/mediaRequests'
import type { Actor, Args } from '../src/domain/types'
import { releaseAgent } from '../src/domain/work'
import { agentTools, context, tools } from '../src/server/catalog'
import { buildMcpCatalog } from '../src/server/mcpCatalog'

const owner: Actor = { kind: 'person', role: 'owner', id: 'owner', name: 'Owner' }
const artist: Actor = { kind: 'agent', role: 'editor', id: 'artist', name: 'Illustrator' }
const peer = { ...artist, id: 'peer' }
const brief = { kind: 'image', format: 'square', prompt: 'Draw a mug' }
const file = { id: 'cover', name: 'Cover.png', key: 'private', type: 'image/png', size: 200 }
const ref = ({ id, version }: Args) => ({ id, version })

function setup() {
  const brand = empty('Coffee')
  const ctx = context(brand, owner)
  const as = (actor: Actor) => ({ ...ctx, actor })
  const run = (actor: Actor, name: string, args: Args = {}) =>
    structuredClone(tools[name].run(as(actor), args))
  const request = (assigneeId?: string) => run(owner, 'request_media', { ...brief, assigneeId })
  const list = (actor = artist) => run(actor, 'list_media_requests')
  const claim = (actor: Actor, task: Args) => run(actor, 'claim_media_request', ref(task))
  const manage = (task: Args, action: string, assigneeId?: string) =>
    run(owner, 'manage_work', { ...ref(task), action, assigneeId })
  return { ctx, brand, as, run, request, list, claim, manage }
}

test('an open media request is claimable through the native MCP catalog and fenced on expiry', () => {
  const { ctx, brand, as, request, run, list, claim } = setup()
  const first = request()
  const second = request('')
  assert.equal(first.media.queue, true)
  assert.equal(first.assigneeId, null)
  assert.throws(() => request('unknown'), { status: 400 })
  assert.throws(() => run(artist, 'request_media', brief), { status: 403 })
  assert.throws(() => run({ ...owner, role: 'viewer' }, 'request_media', brief), { status: 403 })
  brand.agents = [artist, peer]
  assert.deepEqual(list().map(ref), [ref(first), ref(second)])
  assert.deepEqual(run(artist, 'list_briefs'), [])
  assert.throws(() => requireMediaTask(as(artist), first.id, first.version), { status: 403 })
  const args = { brandId: brand.id, ...ref(first), requestId: 'claim' }
  const catalog = buildMcpCatalog(agentTools)
  const op = catalog.resolve('claim_media_request', args)
  const held = run(artist, op.name, op.args)
  assert.equal(held.status, 'claimed')
  assert.equal(Date.parse(held.expiresAt) - Date.parse(ctx.now), 30 * 60_000)
  assert.deepEqual(list(peer).map(ref), [ref(second)])
  assert.throws(() => claim(peer, first), { status: 409 })
  assert.throws(() => finishMediaTask(as(peer), held.id, held.version, file), { status: 403 })
  ctx.now = held.expiresAt
  assert.throws(() => finishMediaTask(as(artist), held.id, held.version, file), { status: 403 })
  const [open] = list(peer)
  assert.equal(open.claimRequired, true)
  const next = claim(peer, open)
  assert.ok(next.version > held.version && next.generation > held.generation)
  assert.throws(() => finishMediaTask(as(artist), held.id, held.version, file), { status: 403 })
  finishMediaTask(as(peer), next.id, next.version, file)
  assert.equal(brand.work.at(-1)?.status, 'completed')
  assert.equal(brand.work.at(-1)?.media?.assetId, file.id)
  assert.throws(() => finishMediaTask(as(peer), next.id, next.version, file), { status: 403 })
})

test('a named or legacy media task is never opened by revocation, release, pause or reopening', () => {
  const { brand, ctx, request, run, list, claim, manage, as } = setup()
  brand.agents = [artist, peer, { id: 'reader', name: 'Reader', media: false }]
  assert.throws(() => request('reader'), { status: 400 })
  const named = request(artist.id)
  assert.equal(named.media.queue, undefined)
  assert.deepEqual(list(peer), [])
  assert.throws(() => claim(peer, named), { status: 403 })
  const held = run(artist, 'claim_work', ref(named))
  const released = run(artist, 'update_work', { ...held, action: 'release' })
  assert.equal(released.assigneeId, artist.id)
  const paused = manage(released, 'pause')
  assert.deepEqual(list(), [])
  const resumed = manage(paused, 'resume')
  const reopened = manage(manage(resumed, 'cancel'), 'reopen')
  assert.equal(reopened.assigneeId, artist.id)
  assert.deepEqual(list(peer), [])
  releaseAgent(brand, artist.id, ctx.now)
  const [legacy] = brand.work
  assert.equal(legacy.assigneeId, null)
  assert.deepEqual(list(peer), [])
  assert.throws(() => run(peer, 'claim_work', ref(legacy)), { status: 403 })
  assert.throws(() => claim(peer, legacy), { status: 403 })
  const open = manage(legacy, 'reassign', '')
  const picked = claim(peer, open)
  const moved = manage(picked, 'reassign', artist.id)
  assert.equal(moved.media.queue, undefined)
  assert.throws(() => requireMediaTask(as(peer), picked.id, picked.version), { status: 403 })
  assert.deepEqual(list(peer), [])
  releaseAgent(brand, artist.id, ctx.now)
  assert.deepEqual(list(peer), [])
})

test('a queued media claim returns to the queue after revocation, with its old version fenced', () => {
  const { brand, ctx, as, request, list, claim } = setup()
  const task = request()
  const held = claim(artist, task)
  releaseAgent(brand, artist.id, ctx.now)
  const [open] = list(peer)
  assert.ok(open.claimRequired && open.version > held.version)
  assert.throws(() => claim(peer, held), { status: 409 })
  assert.throws(() => requireMediaTask(as(artist), held.id, held.version), { status: 403 })
  assert.equal(claim(peer, open).status, 'claimed')
})
