import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GiB, includedStorage } from '../src/domain/storage'
import { deployment, storagePolicy } from '../src/server/deployment'

test('a local install needs no hosted configuration, and only allows explicit safe destinations', () => {
  assert.deepEqual(deployment({}), { edition: 'self-hosted' })
  assert.deepEqual(deployment({ BRAIN_HOSTED_URL: 'https://pilot.example.org/' }), {
    edition: 'self-hosted',
    hostedUrl: 'https://pilot.example.org',
  })
  for (const value of [
    'javascript:alert(1)',
    'http://cloud.example.org',
    'https://token@host.test',
    'https://host.test/path',
  ]) {
    assert.throws(() => deployment({ BRAIN_HOSTED_URL: value }))
  }
})

test('per-brand storage comes only from the self-hosted server and never exposes connection settings', () => {
  assert.deepEqual(storagePolicy({}), { limit: includedStorage, storageHost: 's3' })
  assert.equal(storagePolicy({ BRAIN_STORAGE_GIB: ' ' }).limit, includedStorage)
  for (const size of ['0', '-1', '1.2', '5 GB', '1e2', '257', 'Infinity']) {
    assert.throws(() => storagePolicy({ BRAIN_STORAGE_GIB: size }), /BRAIN_STORAGE_GIB/)
  }
  for (const size of [1, 4, 25, 40, 256]) {
    assert.deepEqual(storagePolicy({ S3_ENDPOINT: 'http://storage:9000', BRAIN_STORAGE_GIB: String(size) }), {
      limit: size * GiB,
      storageHost: 'docker',
    })
  }
  assert.deepEqual(
    storagePolicy({ STORAGE_HOST: 'storage.private', S3_ENDPOINT: 'http://storage.private:9000' }),
    { limit: includedStorage, storageHost: 'render' },
  )
  assert.deepEqual(
    storagePolicy({
      RAILWAY_PROJECT_ID: 'project',
      RAILWAY_SERVICE_ID: 'service',
      S3_ENDPOINT: 'https://files.invalid',
      S3_SECRET_ACCESS_KEY: 'private',
    }),
    { limit: includedStorage, storageHost: 'railway' },
  )
})
