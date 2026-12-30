#!/usr/bin/env bash
# Restore only to a new, isolated Compose project. Never start the writer here.
set -euo pipefail
# shellcheck source=scripts/backup.sh
source "$(dirname "$0")/backup.sh"

check_destination() {
  local empty
  check_app_stopped
  empty=$(run_postgres_tool psql -X -qAt -v ON_ERROR_STOP=1 <<'SQL'
SELECT NOT EXISTS (
  SELECT 1 FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema')
  UNION ALL SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace
  UNION ALL SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
  UNION ALL SELECT 1 FROM pg_type WHERE typnamespace = 'public'::regnamespace
  UNION ALL SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql'
  UNION ALL SELECT 1 FROM pg_largeobject_metadata
);
SQL
  )
  [[ $empty == t ]] || die "Refusing to restore into a nonempty database."
}

begin_maintenance "$@"
for name in database.dump manifest.json manifest.sha256; do
  [[ -f $snapshot/$name && ! -L $snapshot/$name && -s $snapshot/$name ]] ||
    die "Incomplete snapshot. Expected a regular file at $snapshot/$name"
done
[[ -d $snapshot/objects && ! -L $snapshot/objects ]] || die "Missing snapshot object directory."
check_destination
docker compose exec -T db pg_restore --list < "$snapshot/database.dump" > /dev/null

# Check every byte before creating a bucket or writing any objects.
with_storage ro <<'NODE'
import { lstat, readFile } from 'node:fs/promises'

const manifestPath = root + '/manifest.json'
const expected = (await readFile(root + '/manifest.sha256', 'utf8')).trim()
assert.equal(await fileHash(manifestPath), expected, 'Manifest checksum mismatch')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
assert.equal(manifest.format, format, 'Unsupported backup format')
assert.equal(await fileHash(root + '/database.dump'), manifest.databaseSha256, 'Database checksum mismatch')
assert(Array.isArray(manifest.objects), 'Missing object list')
const keys = new Set()
for (const [index, object] of manifest.objects.entries()) {
  const { key, bytes, sha256 } = object
  assert(typeof key === 'string' && key && !keys.has(key), 'Missing or duplicate object key')
  keys.add(key)
  const path = objectPath(index)
  const file = await lstat(path)
  assert(file.isFile() && file.size === bytes, 'Invalid object file ' + index)
  assert.equal(await fileHash(path), sha256, 'Checksum mismatch for object ' + index)
}

try {
  const page = await s3.listObjectsV2({ Bucket, MaxKeys: 1 })
  assert(!page.IsTruncated && !page.Contents?.length, 'Refusing to restore into a nonempty bucket')
} catch (error) {
  if (error.name !== 'NoSuchBucket') throw error
  await s3.createBucket({ Bucket })
}
for (const [index, object] of manifest.objects.entries()) {
  const Key = object.key
  await s3.putObject({
    Bucket, Key, Body: createReadStream(objectPath(index)), ContentLength: object.bytes,
    IfNoneMatch: '*', ContentType: object.contentType, Metadata: object.metadata,
    CacheControl: object.cacheControl, ContentDisposition: object.contentDisposition,
    ContentEncoding: object.contentEncoding, ContentLanguage: object.contentLanguage,
  })
  const restored = await s3.getObject({ Bucket, Key })
  assert.equal(await digest(restored.Body), object.sha256, 'Readback mismatch for object ' + index)
}
console.log('Restored and verified', manifest.objects.length, 'objects')
NODE

# Commit references only after the payloads exist. No DROP, truncation or merge.
check_destination
run_postgres_tool pg_restore --single-transaction --exit-on-error --no-owner --no-privileges \
  < "$snapshot/database.dump"
echo "Database restored. The app is still stopped. See 'Restore a snapshot' in README.md before starting it."
