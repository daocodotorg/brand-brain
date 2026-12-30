// Start a new project from committed Docker inputs only. Never upload the checkout.
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const [mode, workspace, region = 'iad', ...extra] = process.argv.slice(2)
const preview = mode === '--dry-run'
if (
  (!preview && (mode !== '--launch' || !workspace || workspace.startsWith('-'))) ||
  !['sjc', 'iad', 'ams', 'sin'].includes(region) ||
  extra.length
) {
  console.error('Usage: node deploy/railway/launch.mjs --dry-run | --launch WORKSPACE [iad|sjc|ams|sin]')
  process.exit(2)
}
if (
  !preview &&
  ['RAILWAY_TOKEN', 'RAILWAY_PROJECT_ID', 'RAILWAY_ENVIRONMENT_ID', 'RAILWAY_SERVICE_ID'].some(
    (k) => process.env[k],
  )
) {
  throw Error('Use railway login in a shell without project, service or environment overrides.')
}

const root = join(import.meta.dirname, '../..')
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 })
const commit = git('rev-parse', 'HEAD').toString().trim()
if (git('rev-parse', '--show-prefix').toString().trim()) {
  throw Error('Run from the root of a standalone Brand Brain Git repository.')
}
const inputs = [
  'Dockerfile',
  '.dockerignore',
  'package.json',
  'bun.lock',
  'tsconfig.json',
  'vite.config.ts',
  'index.html',
  'LICENSE',
  'public/appearance.js',
  'public/connection-return.html',
  'public/data-deletion.html',
  'public/policies.css',
  'public/privacy.html',
  'public/terms.html',
]
const stage = mkdtempSync(join(tmpdir(), 'daoco-'))
try {
  const files = git('ls-tree', '-r', '--name-only', '-z', commit, 'src', 'scripts', 'public')
    .toString()
    .split('\0')
    .filter(
      (file) =>
        /^src\/([\w-]+\/)*[\w-][\w.-]*\.(ts|tsx|css)$/.test(file) ||
        /^scripts\/[\w-][\w.-]*\.(ts|mjs|sh)$/.test(file) ||
        /^public\/([\w-]+-LICENSE\.txt|[\w-]+\.(svg|woff2?))$/.test(file),
    )
  for (const file of [...inputs, ...files]) {
    const dest = join(stage, file)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, git('cat-file', 'blob', commit + ':' + file))
  }
  console.log('Docker inputs from', commit, '(' + (inputs.length + files.length) + ' files)')
  if (preview) {
    console.log([...inputs, ...files].join('\n'))
    console.log(
      'Would create a Railway project with Postgres, a private bucket (' +
        region +
        ') and an HTTPS app. No API calls made.',
    )
  } else {
    launch()
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}

function launch() {
  const cli = (args, input) =>
    execFileSync('railway', args, {
      cwd: stage,
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'inherit'],
    })
  const json = (...args) => JSON.parse(cli([...args, '--json']))
  cli(['bucket', 'create', '--help'])
  cli(['tcp-proxy', 'list', '--help'])
  const project = json('init', '--workspace', workspace, '--name', 'daoco-brand-brain')
  console.log('New project at https://railway.com/project/' + project.id)
  const bucket = json('bucket', 'create', 'files', '--region', region)
  if (bucket.staged || bucket.name !== 'files')
    throw Error('Review pending bucket changes in the project before continuing.')
  cli(['add', '--database', 'postgres', '--json'])
  // Close public database access on the newly provisioned service, if present.
  const { proxies } = json('tcp-proxy', 'list', '--service', 'Postgres')
  for (const proxy of proxies) {
    const removed = json('tcp-proxy', 'delete', proxy.id, '--yes', '--service', 'Postgres')
    if (!removed.deleted || removed.staged) throw Error('Check public networking on Postgres.')
  }
  const app = json('add', '--service', 'brain')
  const { domain } = json('domain', '--service', app.id, '--port', '3000')
  const origin = new URL(domain)
  if (origin.protocol !== 'https:') throw Error('Expected a generated Railway HTTPS domain.')
  const deploy = { healthcheckPath: '/health', healthcheckTimeout: 300, numReplicas: 1 }
  cli(
    ['environment', 'edit', '--message', 'Check Brand Brain health', '--json'],
    JSON.stringify({ services: { [app.id]: { deploy } } }),
  )
  cli([
    'variable',
    'set',
    '--service',
    app.id,
    '--skip-deploys',
    'PORT=3000',
    'PUBLIC_ORIGIN=' + origin.origin,
    'DATABASE_URL=${{Postgres.DATABASE_URL}}',
    'S3_BUCKET=${{files.BUCKET}}',
    'S3_REGION=${{files.REGION}}',
    'S3_ENDPOINT=${{files.ENDPOINT}}',
    'S3_ACCESS_KEY_ID=${{files.ACCESS_KEY_ID}}',
    'S3_SECRET_ACCESS_KEY=${{files.SECRET_ACCESS_KEY}}',
    'S3_FORCE_PATH_STYLE=false',
  ])
  cli(
    ['variable', 'set', '--service', app.id, '--skip-deploys', '--stdin', 'SETUP_TOKEN'],
    randomBytes(32).toString('base64url'),
  )
  cli(['up', '--service', app.id, '--detach'])
  console.log(
    'Build submitted. Read SETUP_TOKEN in the brain service variables before visiting',
    origin.origin,
  )
}
