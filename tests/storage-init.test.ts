import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3'
import { initStorage } from '../src/server/storage'

test('concurrent bucket creation requires ownership and a successful access check', async (t) => {
  const missing = { $metadata: { httpStatusCode: 404 } }
  const owned = { name: 'BucketAlreadyOwnedByYou', $metadata: { httpStatusCode: 409 } }
  const other = { name: 'BucketAlreadyExists', $metadata: { httpStatusCode: 409 } }
  const denied = { $metadata: { httpStatusCode: 403 } }
  const outcomes = [missing, owned, null, missing, owned, denied, missing, other, denied]
  const calls: string[] = []
  t.mock.method(S3Client.prototype, 'send', async (command: unknown) => {
    if (command instanceof HeadBucketCommand) calls.push('head')
    else if (command instanceof CreateBucketCommand) calls.push('create')
    else assert.fail('Unexpected storage operation')
    const error = outcomes.shift()
    if (error) throw error
    return {}
  })

  await initStorage()
  assert.deepEqual(calls.splice(0), ['head', 'create', 'head'])
  await assert.rejects(initStorage(), (error) => error === denied)
  assert.deepEqual(calls.splice(0), ['head', 'create', 'head'])
  await assert.rejects(initStorage(), (error) => error === other)
  assert.deepEqual(calls.splice(0), ['head', 'create'])
  await assert.rejects(initStorage(), (error) => error === denied)
  assert.deepEqual(calls, ['head'])
})
