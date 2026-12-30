import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { defineSchema } from 'convex/server'
import { defineTestApp } from 'convex-test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as backend from '../convex/summary'
import { parseModuleManifest } from '../src/sdk/index'
import tools from '../src/tools'
import ModulePage from '../src/web/Sample'

const manifest = parseModuleManifest(
  JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8')),
)
const context = { brandName: 'Acorn Press' }

test('the summary uses the brand authorized by the host', async () => {
  assert.deepEqual(manifest.capabilities, ['brand.read'])
  assert.deepEqual(
    manifest.tools.map((tool) => tool.operation),
    Object.keys(tools),
  )
  assert.equal(manifest.tools[0].name, 'sample_summary')
  const expected = { text: 'Sample is connected to Acorn Press.' }
  assert.deepEqual(tools.summary(context), expected)
  const { createTest, internal } = defineTestApp({ schema: defineSchema({}) }).defineModules({ backend })
  const app = createTest()
  assert.deepEqual(await app.query(internal.backend.summary, context), expected)
})

test('the page waits for a user action', () => {
  const html = renderToStaticMarkup(
    createElement(ModulePage, {
      moduleId: manifest.id,
      page: manifest.navigation[0].path,
      run: async () => assert.fail('page should not run a tool on render'),
    }),
  )
  assert.match(html, /Show brand summary/)
})
