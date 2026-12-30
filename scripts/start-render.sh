#!/bin/sh
# Render injects the assigned public URL and the private service hostname at runtime.
set -eu
export PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-${RENDER_EXTERNAL_URL:?Missing Render URL}}"
export S3_ENDPOINT="http://${STORAGE_HOST:?Missing private storage host}:9000"

# The Blueprint can start both containers simultaneously.
node --input-type=module <<'JS'
import { setTimeout as wait } from 'node:timers/promises'
for (let attempt = 0; attempt < 40; attempt++) {
  const response = await fetch(process.env.S3_ENDPOINT + '/minio/health/ready', {
    signal: AbortSignal.timeout(3000),
  }).catch(() => null)
  if (response?.ok) process.exit(0)
  await wait(3000)
}
throw Error('Private storage did not start. Check the brain-files service and its disk.')
JS
exec bun run start
