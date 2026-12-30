#!/usr/bin/env bash
# Local Compose operator snapshot. restore.sh reuses the helpers above the guard.
set -euo pipefail

die() { echo "$*" >&2; exit 1; }

finish_maintenance() {
  local status=$?
  trap - EXIT
  if [[ $resume_app == yes ]]; then
    docker compose start app >&2 || { echo "Could not restart app. Check docker compose ps." >&2; status=1; }
  fi
  rmdir .cache/recovery.lock
  exit "$status"
}

begin_maintenance() {
  umask 077
  [[ $# == 1 && -n $1 ]] || die "Usage: $0 SNAPSHOT_DIRECTORY"
  snapshot=$1
  [[ $snapshot == /* ]] || snapshot=$PWD/$snapshot
  [[ $snapshot != *:* ]] || die "Snapshot paths cannot contain a colon."
  cd "$(dirname "$0")/.."
  mkdir -p .cache
  mkdir .cache/recovery.lock || die "Another recovery operation may be active. See 'Back up and upgrade' in README.md."
  resume_app=no
  trap finish_maintenance EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  db_name=$(docker compose exec -T db sh -ec 'printf "%s" "${POSTGRES_DB:-$POSTGRES_USER}"')
}

check_app_stopped() {
  local services
  services=$(docker compose ps --services)
  if grep -Fxq app <<< "$services"; then
    die "The app must remain stopped during recovery."
  fi
}

run_postgres_tool() {
  docker compose exec -T db sh -ec '
    command=$1
    shift
    exec "$command" --no-password --username="$POSTGRES_USER" --dbname="${POSTGRES_DB:-$POSTGRES_USER}" "$@"
  ' sh "$@"
}

# Prepend the shared storage client to the operation supplied on stdin. The
# one-off container runs only Node, never the server, migrations or workers.
with_storage() {
  {
    cat <<'NODE'
import { S3 } from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import assert from 'node:assert/strict'

process.umask(0o077)
const env = process.env
const db = new URL(env.DATABASE_URL)
assert(db.hostname === 'db' && (!db.port || db.port === '5432') &&
  decodeURIComponent(db.pathname.slice(1)) === process.argv[2], 'Expected the local Compose database')
const Bucket = env.S3_BUCKET
assert(Bucket && env.S3_ENDPOINT && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY, 'Missing S3 settings')
const s3 = new S3({
  endpoint: env.S3_ENDPOINT, region: env.S3_REGION || 'us-east-1', forcePathStyle: env.S3_FORCE_PATH_STYLE !== 'false',
  credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
  requestChecksumCalculation: 'WHEN_REQUIRED',
})
const format = 'daoco-brain-instance/1'
const root = '/snapshot'
const objectPath = index => root + '/objects/' + index
async function digest(stream) {
  const hash = createHash('sha256')
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}
const fileHash = path => digest(createReadStream(path))
NODE
    cat
  } | docker compose run --rm --no-deps -T \
    --user "$(id -u):$(id -g)" --volume "$snapshot:/snapshot:$1" app node --input-type=module - "$db_name"
}

save_snapshot() {
  check_app_stopped

  run_postgres_tool pg_dump --format=custom > "$snapshot/database.dump"
  docker compose exec -T db pg_restore --list < "$snapshot/database.dump" > /dev/null
  with_storage rw <<'NODE'
import { createWriteStream } from 'node:fs'
import { stat, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'

const manifest = {
  format, createdAt: new Date().toISOString(), bucket: Bucket,
  databaseSha256: await fileHash(root + '/database.dump'), objects: [],
}
let token
do {
  const page = await s3.listObjectsV2({ Bucket, ContinuationToken: token })
  for (const { Key, ETag, Size } of page.Contents ?? []) {
    // S3 keys are data, never file paths.
    const path = objectPath(manifest.objects.length)
    const result = await s3.getObject({ Bucket, Key, IfMatch: ETag })
    assert.equal(result.ContentLength, Size, 'Object size changed during backup')
    await pipeline(result.Body, createWriteStream(path, { flags: 'wx' }))
    assert.equal((await stat(path)).size, Size, 'Incomplete object download')
    manifest.objects.push({
      key: Key, bytes: Size, sha256: await fileHash(path),
      contentType: result.ContentType, metadata: result.Metadata,
      cacheControl: result.CacheControl, contentDisposition: result.ContentDisposition,
      contentEncoding: result.ContentEncoding, contentLanguage: result.ContentLanguage,
    })
  }
  const next = page.NextContinuationToken
  assert(!page.IsTruncated || (next && next !== token), 'Invalid S3 continuation token')
  token = next
} while (token)

await writeFile(root + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n')
await writeFile(root + '/manifest.pending', await fileHash(root + '/manifest.json') + '\n')
console.log('Saved', manifest.objects.length, 'objects')
NODE
  check_app_stopped
  # Publish the completion marker only after both commands exit successfully.
  mv "$snapshot/manifest.pending" "$snapshot/manifest.sha256"
  echo "Backup complete at $snapshot"
}

[[ ${BASH_SOURCE[0]} == "$0" ]] || return 0

begin_maintenance "$@"
mkdir "$snapshot" || die "Use a new snapshot directory with an existing parent."
mkdir "$snapshot/objects"
services=$(docker compose ps --services)
if grep -Fxq app <<< "$services"; then
  resume_app=yes
  docker compose stop app
fi
save_snapshot
