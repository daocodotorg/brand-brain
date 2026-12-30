import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseModuleManifest } from '../src/sdk/index'

const root = fileURLToPath(new URL('../', import.meta.url))
const example = join(root, 'examples/sample')
const base = 'packages/module'
const usage = 'Usage: bun run create-module <lowercase-kebab-id> [new-project-directory]'

// Only these reviewed files can enter a scaffold. Never walk a developer's checkout.
const files = [
  '.github/workflows/checks.yml',
  '.gitignore',
  'README.md',
  ...[
    'bun.lock',
    'convex/summary.ts',
    'module.json',
    'package.json',
    'src/tools.ts',
    'src/web/Sample.tsx',
    'tests/module.test.ts',
    'tsconfig.json',
  ].map((path) => join(base, path)),
]

export function createModule(id: string, destination = id) {
  const manifestPath = join(base, 'module.json')
  const template = JSON.parse(readFileSync(join(example, manifestPath), 'utf8'))
  parseModuleManifest({ ...template, id })
  const name = id
    .split('-')
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('')
  const tool = id.replaceAll('-', '_') + '_summary'
  function render(text: string) {
    return text.replace(/sample_summary|brain-module-sample|\bsample\b|Sample/g, (token) => {
      if (token === 'sample_summary') return tool
      if (token === 'brain-module-sample') return 'brain-module-' + id
      return token === 'Sample' ? name : id
    })
  }
  const output = new Map<string, string>()
  for (const path of files) {
    const source = readFileSync(join(example, path), 'utf8')
    // Avoid substitutions in dependency metadata or integrity hashes.
    const body = path.endsWith('bun.lock')
      ? source.replace('"brain-module-sample"', JSON.stringify('brain-module-' + id))
      : render(source)
    output.set(render(path), body)
  }
  output.set(join(base, 'src/sdk/index.ts'), readFileSync(join(root, 'src/sdk/index.ts'), 'utf8'))
  output.set(join(base, 'LICENSE'), readFileSync(join(root, 'LICENSE'), 'utf8'))
  parseModuleManifest(JSON.parse(output.get(manifestPath)!))

  // Exclusive creation also rejects existing symlinks. Never overwrite an existing project.
  const directory = resolve(destination)
  mkdirSync(directory)
  try {
    for (const [path, body] of output) {
      const target = join(directory, path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, body, { flag: 'wx' })
    }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
  return directory
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [id, directory, ...extra] = process.argv.slice(2)
  try {
    if (id === '--help' || id === '-h') console.log(usage)
    else {
      if (!id || extra.length) throw new Error(usage)
      const project = createModule(id, directory)
      console.log(`Created ${project}. See README.md for local checks and CI setup.`)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
