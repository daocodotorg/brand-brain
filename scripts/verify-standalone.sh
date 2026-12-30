#!/usr/bin/env bash
# Run on a local Docker engine with Compose v2.24+ or v5. No host Node installation needed.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
fail() { echo "$*" >&2; exit 1; }
nonce() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

# CI can run the two halves on independent hosts. Only synthetic fixture data leaves the source job.
mode=${1:-local}
case "$mode" in
  local) ;;
  source|restore) [[ $# == 2 && $2 == /* ]] || fail 'Supply an absolute test fixture directory.' ;;
  *) fail 'Expected local, source or restore.' ;;
esac
mkdir -p .cache
scratch=$(mktemp -d "$PWD/.cache/standalone.XXXXXXXX")
run="brain-check-$(nonce | cut -c1-20)"
source_project="$run-source"
restore_project="$run-restore"
image="$run-app:local"
unset COMPOSE_ENV_FILES
export COMPOSE_FILE="$PWD/compose.yaml:$scratch/offline.yaml" COMPOSE_PATH_SEPARATOR=:
unset GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET X_CLIENT_ID X_CLIENT_SECRET SMTP_URL SMTP_FROM
export COMPOSE_DISABLE_ENV_FILE=1 PUBLIC_ORIGIN='' BRAIN_PORT=0
export COMPOSE_PROJECT_NAME=$source_project

# Remove the published app port and make both networks internal, including during first boot.
cat > "$scratch/offline.yaml" <<YAML
services:
  app:
    image: $image
    pull_policy: never
    ports: !reset []
networks:
  default:
    internal: true
  backend:
    internal: true
YAML

cleanup() {
  local status=$?
  trap - EXIT
  docker compose -p "$source_project" down --volumes || status=1
  docker compose -p "$restore_project" down --volumes || status=1
  if docker image inspect "$image" >/dev/null 2>&1; then
    docker image rm "$image" >/dev/null || status=1
  fi
  rm -rf "$scratch"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# Give backup and restore a private maintenance lock. COMPOSE_FILE points to the actual checkout.
mkdir "$scratch/scripts"
cp scripts/backup.sh scripts/restore.sh "$scratch/scripts/"
revision=$(git rev-parse HEAD 2>/dev/null || echo "${GITHUB_SHA:-unknown}")
if [[ -n $(git status --porcelain 2>/dev/null) ]]; then revision="$revision (dirty checkout)"; fi
printf 'Standalone verification at %s, revision %s, host %s\n' \
  "$(date -u +%FT%TZ)" "$revision" "$(uname -sm)"
docker compose version
docker version --format 'Docker engine {{.Server.Version}} ({{.Server.Os}}/{{.Server.Arch}})'
echo 'Acquiring release images and building the application'
docker compose pull --policy missing credentials db storage
docker compose build app
docker image inspect "$image" --format 'App image {{.Id}}'

up_offline() {
  docker compose up -d --wait --wait-timeout 150 --no-build --pull never "$@"
}

verify_networks() {
  local service container networks network
  for service in app db storage; do
    container=$(docker compose ps -q "$service")
    [[ $(docker inspect -f '{{len .HostConfig.PortBindings}}' "$container") == 0 ]] ||
      fail "$service exposes a host port"
    networks=$(docker inspect -f '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}' "$container")
    [[ -n $networks ]] || fail "Missing $service networks"
    for network in $networks; do
      [[ $(docker network inspect -f '{{.Internal}}' "$network") == true ]] ||
        fail "$service is on a non-internal network"
    done
  done
  docker compose exec -T app node --input-type=module - network < tests/standalone.mjs
}

fingerprint() {
  # Supply the password over stdin, never a command argument.
  printf '%s' "$password" | docker compose exec -T app node --input-type=module --eval "$(cat tests/standalone.mjs)" snapshot
}

if [[ $mode == restore ]]; then
  cp -R "$2/snapshot" "$scratch/snapshot"
  before=$(cat "$2/expected.sha256")
  [[ $before =~ ^[0-9a-f]{64}$ ]] || fail 'Invalid fixture digest'
else
  echo 'Booting a fresh installation with no external networks or published ports'
  up_offline
  verify_networks
  # Keep setup credentials out of logs, command arguments and files.
  setup=$(docker compose logs --no-color --no-log-prefix app |
    awk '/First owner setup token:/ { value=$NF } END { print value }')
  [[ -n $setup ]] || fail 'Missing first-owner setup token'
  SETUP_TOKEN="$setup" docker compose exec -T -e SETUP_TOKEN -e BASE_URL=http://127.0.0.1:3000 \
    app node --input-type=module - < tests/acceptance.mjs
  unset setup

  # The acceptance test intentionally discards its random password. Recover that same test account.
  docker compose stop app
  password=$(nonce)
  printf '%s' "$password" | docker compose run --rm --no-deps -T app \
    node --import tsx scripts/recover.ts owner@example.test
  up_offline
  before=$(fingerprint)
  [[ $before =~ ^[0-9a-f]{64}$ ]] || fail 'Expected a snapshot digest'
  echo "Authenticated brand and asset SHA-256: $before"

  echo 'Recreating containers with the original volumes'
  docker compose down
  up_offline
  verify_networks
  after=$(fingerprint)
  [[ $after == "$before" ]] || fail 'Brand or asset changed after restart'
  echo 'Restart verified. Taking a full backup and removing source volumes.'
  bash "$scratch/scripts/backup.sh" "$scratch/snapshot"
  docker compose down --volumes

  if [[ $mode == source ]]; then
    mkdir "$2"
    printf '%s\n' "$before" >"$2/expected.sha256"
    cp -R "$scratch/snapshot" "$2/snapshot"
    echo 'Synthetic fixture prepared for the independent recovery test.'
    exit 0
  fi
fi

echo 'Restoring into a second offline project with fresh volumes and storage credentials'
export COMPOSE_PROJECT_NAME=$restore_project
up_offline db storage
bash "$scratch/scripts/restore.sh" "$scratch/snapshot"
if [[ $mode == restore ]]; then
  # No raw password, bearer token or session secret crosses the runner boundary.
  password=$(nonce)
  printf '%s' "$password" | docker compose run --rm --no-deps -T app \
    node --import tsx scripts/recover.ts owner@example.test
fi
up_offline
verify_networks
restored=$(fingerprint)
[[ $restored == "$before" ]] || fail 'Brand or asset changed after restore'
echo "Verified offline enrollment, review and handoff, portable import, login, restart and full restore: $restored"
