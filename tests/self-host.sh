#!/usr/bin/env bash
# Synthetic upgrade with a new schema version. Docker, Bash and a local engine.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$PWD
unset COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PROJECT_NAME BRAIN_REVISION BRAIN_STORAGE_GIB BRAIN_HOSTED_URL
unset GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET X_CLIENT_ID X_CLIENT_SECRET SMTP_URL SMTP_FROM PUBLIC_ORIGIN
export COMPOSE_DISABLE_ENV_FILE=1 BRAIN_PORT=0 COMPOSE_COMPATIBILITY=0
nonce() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
run="brain-upgrade-$(nonce | cut -c1-16)"
live="$run-source"
copy="$run-restore"
mkdir -p .cache
scratch=$(mktemp -d "$PWD/.cache/self-host.XXXXXXXX")
release="$scratch/release"
snapshot="$scratch/snapshot"
cleanup() {
  local status=$? project
  trap - EXIT
  for project in "$live" "$copy"; do
    docker compose -p "$project" -f "$root/compose.yaml" down --volumes --rmi local || status=1
  done
  rm -rf "$scratch"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

mkdir -p "$release/scripts"
cp -R Dockerfile .dockerignore compose.yaml src public index.html LICENSE package.json bun.lock \
  tsconfig.json vite.config.ts "$release/"
cp scripts/{backup.sh,restore.sh,self-host.sh,start-render.sh,recover.ts,convex-selfhost-web.ts} "$release/scripts/"
cd "$release"
# Canary inputs that used to be copied wholesale.
touch public/private-canary.txt scripts/private-canary.ts src/server/private-canary.ts .env.local
stack() { docker compose -p "$project" -f compose.yaml "$@"; }
reject() { if "$@"; then echo "Expected refusal." >&2; exit 1; fi; }
fingerprint() {
  printf '%s' "$password" | stack exec -T app node --input-type=module --eval "$(cat "$root/tests/standalone.mjs")" snapshot
}
sql() { stack exec -T db psql -XqAt -U brain -d brain -v ON_ERROR_STOP=1 -c "$1"; }
app_image() { docker inspect -f '{{.Image}}' "$(stack ps -q app)"; }
project=$live
original=$(nonce | cut -c1-40)
export BRAIN_REVISION="$original"
BRAIN_REVISION=latest reject bash scripts/self-host.sh install "$live"
bash scripts/self-host.sh install "$live"
reject bash scripts/self-host.sh install "$live"
before_image=$(app_image)
revision() { docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1"; }
[[ $(revision "$before_image") == "$original" ]]
[[ $(stack port app 3000) == 127.0.0.1:* ]]
# shellcheck disable=SC2016 # evaluated in the container
stack exec -T app sh -ec '
  test "$(id -u)" != 0
  for path in .env.local .git docs tests deploy convex src/web dist/private-canary.txt scripts/private-canary.ts src/server/private-canary.ts src/cloud/api.ts scripts/convex-selfhost-web.ts; do
    test ! -e "$path"
  done
  test -z "$(find dist -name "*.map" -print -quit)"
  test -s dist/third-party-licenses.txt
  test -f dist/privacy.html
  test -f dist/appearance.js
  test -f scripts/recover.ts
'
setup=$(stack logs --no-color --no-log-prefix app | awk '/First owner setup token:/ { token=$NF } END { print token }')
[[ -n $setup ]]
SETUP_TOKEN="$setup" stack exec -T -e SETUP_TOKEN -e BASE_URL=http://127.0.0.1:3000 \
  app node --input-type=module - < "$root/tests/acceptance.mjs"
unset setup
stack stop app
password=$(nonce)
printf '%s' "$password" | stack run --rm --no-deps -T app node --import tsx scripts/recover.ts owner@example.test
stack up -d --wait --no-build --pull never app
before=$(fingerprint)
[[ $before =~ ^[0-9a-f]{64}$ ]]
version=$(sql 'select max(version) from schema_migrations')
db=$(stack ps -q db)
store=$(stack ps -q storage)

# Use a different release directory and a new, incompatible schema version.
cp -R "$release" "$scratch/next"
cd "$scratch/next"
BRAIN_REVISION=$(nonce | cut -c1-40)
awk '/^const migrations = \[/ { migrations=1 }
     migrations && /^]/ { print "  `CREATE TABLE self_host_probe(id integer);`,"; migrations=0 }
     { print }' src/server/migrations.ts > migrations.tmp
mv migrations.tmp src/server/migrations.ts
bash scripts/self-host.sh upgrade "$live" "$snapshot"
[[ $(revision "$(app_image)") == "$BRAIN_REVISION" && $BRAIN_REVISION != "$original" ]]
[[ $(stack ps -q db) == "$db" && $(stack ps -q storage) == "$store" ]]
[[ $(sql 'select max(version) from schema_migrations') == $((version + 1)) ]]
[[ $(fingerprint) == "$before" ]]
echo "Verified upgraded schema, unchanged services, owner, brands and assets: $before"
sql 'insert into self_host_probe values (1)'
reject bash scripts/self-host.sh upgrade "$live" "$snapshot"
reject bash scripts/self-host.sh rollback "$live" "$snapshot"
stack stop app
cd "$release"
# This run's uniquely labelled test image must be recoverable without a local cache.
docker image rm "$before_image" >/dev/null
if docker image inspect "$before_image" >/dev/null 2>&1; then exit 1; fi

mv "$snapshot/previous-image.sha256" "$snapshot/good.sha256"
echo wrong > "$snapshot/previous-image.sha256"
reject bash scripts/self-host.sh rollback "$copy" "$snapshot"
mv "$snapshot/good.sha256" "$snapshot/previous-image.sha256"
project=$copy
bash scripts/self-host.sh rollback "$copy" "$snapshot"
[[ $(app_image) == "$before_image" && $(stack ps -q db) != "$db" && $(stack ps -q storage) != "$store" ]]
[[ $(sql 'select max(version) from schema_migrations') == "$version" ]]
[[ $(fingerprint) == "$before" ]]
project=$live
[[ -z $(stack ps -q app) && $(sql 'select id from self_host_probe') == 1 ]]
echo "Verified isolated rollback, original image $before_image, schema $version and data: $before"
