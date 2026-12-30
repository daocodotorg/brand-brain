import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { createModule } from '../scripts/create-module'
import { MODULE_CAPABILITIES, MODULE_SDK_VERSION, parseModuleManifest } from '../src/sdk/index'

const sample = parseModuleManifest(
  JSON.parse(readFileSync('examples/sample/packages/module/module.json', 'utf8')),
)
const tool = sample.tools[0]
const page = sample.navigation[0]

test('v1 parses independent copies and supports nested pages and host-defined operations', () => {
  const input = {
    ...sample,
    tools: [{ ...tool, name: 'get_details', operation: 'getDetails' }],
    navigation: [page, { path: 'sample/details', label: 'Details' }],
    capabilities: [...MODULE_CAPABILITIES],
    ui: 'web/pages/Overview.tsx',
  }
  const manifest = parseModuleManifest(input)
  assert.equal(MODULE_SDK_VERSION, 1)
  assert.deepEqual(manifest, input)
  input.tools[0].operation = 'unreviewed'
  input.navigation.pop()
  input.capabilities.pop()
  assert.equal(manifest.tools[0].operation, 'getDetails')
  assert.equal(manifest.navigation.length, 2)
  assert.deepEqual(manifest.capabilities, MODULE_CAPABILITIES)
  assert.deepEqual(parseModuleManifest({ ...sample, capabilities: [] }).capabilities, [])
})

test('rejects incompatible versions, extra fields, unknown capabilities and ambiguous registrations', () => {
  for (const invalid of [null, [], 0, 'sample', Object.create(sample), {}])
    assert.throws(() => parseModuleManifest(invalid), TypeError)

  for (const [key, values] of Object.entries({
    id: ['Sample', '../sample', 'constructor', 'a'.repeat(49), 'a--b', '1', 'bad_id', ''],
    version: [1, 'latest', 'v1.2.3', '1', '1.0', '01.0.0', '1.0.0-alpha'],
    sdkVersion: ['1', 0, 2, undefined],
    name: [null, '', '  ', 'Foo\nBar', 'Spoof\u202ename'],
    capabilities: [
      null,
      'brand.read',
      ['brand.*'],
      ['BRAND.READ'],
      ['brand.read', 'brand.read'],
      ['files.delete'],
    ],
    tools: [null, [], [tool, tool], [undefined], [{ ...tool, args: {} }], new Array(2)],
    navigation: [null, [], [page, page], [{ ...page, url: 'https://example.org' }]],
    ui: [
      'web/../../view.tsx',
      'https://example.org/page',
      '/web/App.tsx',
      'web\\App.tsx',
      'web/App.tsx?raw',
      'web/a.js',
    ],
    install: [true],
  })) {
    for (const value of values)
      assert.throws(() => parseModuleManifest({ ...sample, [key]: value }), TypeError, key)
  }
})

test('rejects unsafe paths, malformed tool names and object property lookups', () => {
  for (const path of [
    '/sample',
    'sample/',
    'sample//details',
    '../details',
    '%2e%2e',
    'sample#a',
    'foo/constructor',
  ])
    assert.throws(() => parseModuleManifest({ ...sample, navigation: [{ ...page, path }] }), /path/)
  for (const name of ['a_b_', '_tool', 'Tool', 'tool.name', 'a'.repeat(65), 'constructor'])
    assert.throws(() => parseModuleManifest({ ...sample, tools: [{ ...tool, name }] }), /name/)
  for (const operation of ['__proto__', 'toString', 'constructor', '../handler', 'a'.repeat(81)])
    assert.throws(() => parseModuleManifest({ ...sample, tools: [{ ...tool, operation }] }), /operation/)
})

test('the generated repository is self-contained and never overwrites an existing destination', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'brain-module-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const destination = join(root, 'project')
  assert.throws(() => createModule('../escape', destination), TypeError)
  assert.deepEqual(readdirSync(root), [])
  createModule('paper-trail', destination)
  const pkg = join(destination, 'packages/module')
  const read = (file: string) => readFileSync(join(pkg, file), 'utf8')
  const manifest = parseModuleManifest(JSON.parse(read('module.json')))
  assert.equal(manifest.id, 'paper-trail')
  assert.equal(manifest.tools[0].name, 'paper_trail_summary')
  assert.equal(manifest.ui, 'web/PaperTrail.tsx')
  assert.match(read('src/' + manifest.ui), /run\('paper_trail_summary', \{\}\)/)
  assert.equal(read('src/sdk/index.ts'), readFileSync('src/sdk/index.ts', 'utf8'))
  const handlers = (await import(pathToFileURL(join(pkg, 'src/tools.ts')).href)).default
  assert.deepEqual(handlers[manifest.tools[0].operation]({ brandName: 'Acorn Press' }), {
    text: 'PaperTrail is connected to Acorn Press.',
  })
  const workflow = readFileSync(join(destination, '.github/workflows/checks.yml'), 'utf8')
  assert.match(workflow, /blacksmith-4vcpu-ubuntu-2404/)
  assert.match(workflow, /head.repo.full_name != github.repository/)
  assert.match(workflow, /npm pack --ignore-scripts --offline/)
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && github\.event\.repository\.private/)
  assert.ok(workflow.includes('module-${{ github.sha }}-${{ github.run_attempt }}'))
  assert.doesNotMatch(workflow, /pull_request_target|secrets\./)
  writeFileSync(join(pkg, 'module.json'), 'preserve me')
  assert.throws(() => createModule('other', destination), /EEXIST/)
  const link = join(root, 'link')
  symlinkSync(destination, link)
  assert.throws(() => createModule('other', link), /EEXIST/)
  assert.equal(read('module.json'), 'preserve me')
})
