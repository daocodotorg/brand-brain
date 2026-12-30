import test from 'node:test'
import assert from 'node:assert/strict'
import { createModuleSession } from '../src/web/moduleSession'

test('module state survives leaving a view and late saves go to the original installation', () => {
  const old = createModuleSession()
  const open = (session: typeof old) =>
    session.field(
      'drafts',
      () => ({ dirty: false, body: '' }),
      (value) => value.dirty,
    )
  const editor = open(old)
  let changes = 0
  const dispose = old.subscribe(() => {
    changes++
  })
  editor.write({ dirty: true, body: 'My draft' })
  editor.write((current) => current)
  assert.equal(changes, 1)
  assert.equal(old.hasChanges(), true)
  dispose()
  const resume = open(old)
  assert.equal(resume.read().body, 'My draft')
  const other = createModuleSession()
  const reconnected = open(other)
  resume.write((current) => ({ ...current, body: current.body + '!' }))
  editor.write((current) => ({ ...current, dirty: false }))
  assert.equal(resume.read().body, 'My draft!')
  assert.equal(old.hasChanges(), false)
  assert.equal(changes, 1)
  assert.deepEqual(reconnected.read(), { dirty: false, body: '' })
  assert.equal(other.hasChanges(), false)
})
