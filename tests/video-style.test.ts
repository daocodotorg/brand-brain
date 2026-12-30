import assert from 'node:assert/strict'
import { test } from 'node:test'
import { empty } from '../src/server/db'
import { agentTools, context, tools } from '../src/server/tools'
import { videoFormats, videoStyle } from '../src/web/VideoStyle'

test('each video format provides a usable editing guide without a configured identity', () => {
  for (const format of videoFormats) {
    const draft = videoStyle(format)
    assert.equal(draft.kind, 'skill')
    assert.ok(draft.body.includes(format.ratio))
    assert.ok(draft.body.includes(format.size))
    assert.ok(draft.body.includes(`${format.fps} fps`))
    assert.match(draft.body, /## Review checklist/)
    assert.doesNotMatch(draft.body, /undefined|null/)
  }
})

test('published video styles stay searchable, versioned and portable with their original type and colors', () => {
  const brand = empty('Studio')
  const editor = context(brand, { id: 'p', name: 'Pat', kind: 'person', role: 'editor' })
  const agent = context(brand, { id: 'a', name: 'Assistant', kind: 'agent', role: 'viewer' })
  const original = {
    colors: ['#112233', '#FAFAFA', '#FF5500'],
    font: 'Georgia',
    bodyFont: 'Inter',
    tagline: '',
  }
  tools.set_identity.run(editor, original)
  const draft = videoStyle(videoFormats[0], brand.settings.identity)
  const { id } = tools.save_playbook.run(editor, draft)
  tools.publish_playbook.run(editor, { id, version: 1 })
  tools.set_identity.run(editor, { ...original, font: 'Arial' })
  tools.save_playbook.run(editor, { id, baseVersion: 1, body: 'New direction' })

  const [match] = agentTools.search_playbooks.run(agent, { kind: 'skill', query: 'video style' })
  assert.equal(match.id, id)
  assert.equal(match.publishedVersion, 1)
  const published = agentTools.read_playbook.run(agent, { id, version: match.publishedVersion })
  assert.equal(published.body, draft.body)
  assert.match(published.skillMd, /^---\nname: video-style-vertical-short\n/)
  for (const item of [original.font, original.bodyFont, ...original.colors])
    assert.ok(published.skillMd.includes(item))
  assert.doesNotMatch(published.skillMd, /New direction|Arial/)
})
