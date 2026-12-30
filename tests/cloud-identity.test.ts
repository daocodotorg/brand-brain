import assert from 'node:assert/strict'
import test from 'node:test'
import { call, origin, setup } from './cloudMcpFixture'

test('Full Brain prepares identity changes, reads only until the person saves, and verifies the result', async (t) => {
  const { state, issue, brandId, client, human } = await setup(t)
  const sdk = await client((await issue({ independent: true })).token)
  const reader = await client((await issue()).token)
  const args = {
    brandId,
    name: 'prepare_identity',
    arguments: {
      colors: ['#222222', '#ffffff', '#123456'],
      font: 'Instrument Serif',
      bodyFont: 'Instrument Sans',
      tagline: 'From the farm',
    },
  }
  await call(reader, 'call_tool', args, true)
  await call(sdk, 'call_tool', { ...args, name: 'set_identity' }, true)
  await call(sdk, 'call_tool', { ...args, arguments: { name: 'Other' } }, true)
  const result = await call(sdk, 'call_tool', args)
  assert.equal(result.applied, false)
  assert.ok(result.confirmationUrl.startsWith(origin + '/#/' + brandId + '/brain?'))
  assert.deepEqual(result.after, args.arguments)
  assert.equal((await state()).settings.identity, undefined)
  await human('set_identity', result.after)
  const current = await call(sdk, 'call_tool', { brandId, name: 'get_context' })
  assert.deepEqual(current.identity, result.after)
})
