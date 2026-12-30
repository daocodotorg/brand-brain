import assert from 'node:assert/strict'
import test from 'node:test'
import type { Args } from '../src/domain/types'
import { context, tools } from '../src/server/catalog'
import { exportBrand, importBrand } from '../src/server/archive'
import { call, origin, setup } from './cloudMcpFixture'

const draft = {
  source: 'conversation',
  kind: 'skill',
  title: 'Roasting checklist',
  summary: 'Before each batch',
  body: 'Compare the sample with the tasting chart.',
  requestId: 'chat-method',
}

test('a conversation produces one draft. Full Brain can only discover and read published versions', async (t) => {
  const { issue, client, human, state, brandId, other } = await setup(t)
  const sdk = await client((await issue({ independent: true })).token)
  const op = (name: string, args: Args, denied = false) =>
    call(sdk, 'call_tool', { brandId, name, arguments: args }, denied)
  const discovery = await call(sdk, 'search_tools', { brandId, query: 'draft_playbook', effect: 'write' })
  assert.ok(discovery.tools.some((x: Args) => x.name === 'draft_playbook'))
  const saved = await op('draft_playbook', draft)
  const { id } = saved
  assert.deepEqual(saved, {
    id,
    version: 1,
    status: 'draft',
    playbookUrl: origin + '/#/' + brandId + '/playbooks/' + id,
  })
  assert.deepEqual(await op('draft_playbook', draft), saved)
  await op('draft_playbook', { ...draft, title: 'Duplicate' }, true)
  await op('draft_playbook', { ...draft, requestId: 'edit', id }, true)
  await op('draft_playbook', { ...draft, requestId: 'cross', workId: 'no' }, true)
  await call(sdk, 'call_tool', { brandId: other, name: 'draft_playbook', arguments: draft }, true)
  await op('publish_playbook', { id, version: 1, requestId: 'publish' }, true)
  await op('read_playbook', { id }, true)
  assert.doesNotMatch(
    JSON.stringify(await op('search_playbooks', { query: 'Roasting' })),
    /Roasting checklist/,
  )
  const b = await state()
  assert.equal(b.playbooks.length, 1)
  assert.deepEqual(b.playbooks[0].createdFrom, { kind: 'conversation' })
  await human('publish_playbook', { id, version: 1 })
  await human('save_playbook', { id, baseVersion: 1, title: 'Private-V2', body: 'Unpublished secret' })
  const copy = await op('read_playbook', { id })
  assert.equal(copy.version, 1)
  assert.equal(copy.body, draft.body)
  assert.match(copy.skillMd, /tasting chart/)
  assert.doesNotMatch(JSON.stringify(copy), /history|createdFrom|Private-V2|Unpublished secret|"by"/)
  assert.match(JSON.stringify(await op('search_playbooks', { query: 'Roasting' })), /Roasting checklist/)
  assert.doesNotMatch(
    JSON.stringify(await op('search_playbooks', { query: 'Unpublished secret' })),
    /Roasting checklist|Private-V2/,
  )
  await op('read_playbook', { id, version: 2 }, true)
  const reader = await client((await issue()).token)
  for (const name of ['read_playbook', 'draft_playbook', 'search_playbooks'])
    await call(
      reader,
      'call_tool',
      { brandId, name, arguments: name === 'draft_playbook' ? draft : { id } },
      true,
    )
})

test('only a finished brief visible to the agent can be attributed as a playbook source', async (t) => {
  const { issue, client, human, brandId, state } = await setup(t)
  const sdk = await client((await issue({ independent: true })).token)
  const op = (name: string, args: Args, denied = false) =>
    call(sdk, 'call_tool', { brandId, name, arguments: args }, denied)
  await human('set_personal_review', { version: 0, mode: 'skip' })
  const { id, version, generation } = await op('start_brief', { title: 'Compare samples', requestId: 'new' })
  const save = { ...draft, source: 'work', workId: id, workVersion: version }
  await op('draft_playbook', save, true)
  const done = await op('update_brief', {
    id,
    version,
    generation,
    action: 'complete',
    output: 'Private sample 225.',
    requestId: 'done',
  })
  assert.equal(done.status, 'completed')
  await op('draft_playbook', save, true)
  save.workVersion = done.version
  const second = await client((await issue({ independent: true })).token)
  await call(second, 'call_tool', { brandId, name: 'draft_playbook', arguments: save }, true)
  const saved = await op('draft_playbook', save)
  assert.deepEqual(await op('draft_playbook', save), saved)
  const [p] = (await state()).playbooks
  assert.deepEqual(p.createdFrom, { kind: 'work', id, version: done.version })
  assert.doesNotMatch(JSON.stringify(p), /Private sample/)
})

test('run notes need a person and shared discussion. Both kinds of run link survive a portable round trip', async (t) => {
  const { human, issue, client, brandId, state } = await setup(t)
  const writer = await issue({ independent: true })
  const sdk = await client(writer.token)
  const task = await human('create_work', { title: 'Prepare release notes' })
  const withNotes = { ...draft, workId: task.id }
  const ctx = context(await state(), { id: 'owner', kind: 'person', role: 'owner', name: 'Owner' })
  const direct = {
    id: crypto.randomUUID(),
    at: ctx.now,
    from: 'owner',
    author: 'Owner',
    to: writer.id,
    fromKind: 'person',
    workId: task.id,
    body: 'Private planning details',
    replyTo: null,
  }
  ctx.brand.messages.push(direct)
  assert.throws(() => tools.draft_playbook.run(ctx, withNotes), { status: 403 })
  await human('send_message', { workId: task.id, body: 'Use the launch checklist' })
  await call(sdk, 'call_tool', { brandId, name: 'draft_playbook', arguments: withNotes }, true)
  const first = await human('draft_playbook', withNotes)
  const claim = await human('claim_work', { id: task.id, version: task.version })
  const done = await human('update_work', {
    id: task.id,
    version: claim.version,
    generation: claim.generation,
    action: 'complete',
    output: 'Finished notes',
  })
  const second = await human('draft_playbook', {
    ...withNotes,
    source: 'work',
    workVersion: done.version,
    requestId: 'work-method',
  })
  const brand = await state()
  brand.messages.push(direct)
  const restored = await importBrand(await exportBrand(brand, async () => assert.fail()), 'fresh', async () =>
    assert.fail(),
  )
  assert.deepEqual(restored.playbooks.find((p) => p.id === first.id)?.createdFrom, {
    kind: 'conversation',
    workId: task.id,
  })
  assert.deepEqual(restored.playbooks.find((p) => p.id === second.id)?.createdFrom, {
    kind: 'work',
    id: task.id,
    version: done.version,
  })
  assert.doesNotMatch(JSON.stringify(restored), /Private planning details/)
  brand.playbooks[1].createdFrom.version = done.version + 1
  await assert.rejects(
    exportBrand(brand, async () => assert.fail()),
    /Invalid playbook source/,
  )
})
