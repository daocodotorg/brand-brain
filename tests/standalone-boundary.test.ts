import test from 'node:test'
import assert from 'node:assert/strict'
import { context, tools, agentTools } from '../src/server/catalog'
import { hostedTools } from '../src/cloud/agentTools'
import { buildMcpCatalog } from '../src/server/mcpCatalog'
import { empty } from '../src/domain/empty'
import { moduleKeys } from '../src/domain/modules'

test('historical installations do not activate handlers or MCP operations in standalone Brain', async () => {
  const brand = empty('Archive')
  brand.modules = { social: { id: 'old', version: 1 }, search: { id: 'other', version: 1 } }
  const ctx = context(brand, { id: 'person', kind: 'person', name: 'Owner', role: 'owner' })
  assert.deepEqual(moduleKeys, [])
  assert.deepEqual(tools.list_modules.run(ctx, {}), [])
  for (const registry of [tools, agentTools, hostedTools]) {
    assert.equal(
      Object.values(registry).some((tool) => !!tool.module),
      false,
    )
    assert.ok(Object.hasOwn(registry, 'search'))
    assert.ok(Object.hasOwn(registry, 'get_brief'))
    for (const name of [
      'connect_module',
      'configure_module',
      'submit_social_draft',
      'create_search_task',
      'create_visibility_task',
    ])
      assert.equal(Object.hasOwn(registry, name), false)
  }
  for (const registry of [agentTools, hostedTools]) {
    const mcp = buildMcpCatalog(registry)
    const fake = new Map([['social', { installationId: 'old', settingsVersion: 1 }]])
    const result = await mcp.search({ brandId: brand.id, module: 'social' }, async () => fake)
    assert.deepEqual(result.tools, [])
    assert.throws(() =>
      mcp.resolve('call_tool', { brandId: brand.id, name: 'submit_social_draft', arguments: {} }),
    )
  }
})

test('imported reviews are historical even for an owner', () => {
  const brand = empty('Archived work')
  const ctx = context(brand, { id: 'person', kind: 'person', name: 'Owner', role: 'owner' })
  for (const historical of [{ social: { platform: 'threads' } }, { searchStages: [] }] as const) {
    const review = tools.request_review.run(ctx, { title: 'Imported review', body: 'Saved copy' })
    Object.assign(
      brand.reviews.find((r) => r.id === review.id)!,
      historical,
    )
    const data = { id: review.id, version: review.version }
    for (const [name, input] of [
      ['edit_review', { body: 'Update' }],
      ['request_review', { title: 'Changed', body: 'Changed copy' }],
      ['decide_review', { decision: 'approved' }],
      ['comment_review', { body: 'Reply' }],
    ] as const) {
      assert.throws(() => tools[name].run(ctx, { ...data, ...input }), /read-only/)
    }
    assert.equal(brand.reviews.find((r) => r.id === review.id)?.body, 'Saved copy')
  }
})
