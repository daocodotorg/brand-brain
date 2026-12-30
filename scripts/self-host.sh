#!/usr/bin/env bash
# Run from a verified release of the stock Compose stack. No registry login,
# package manager or changes to the operator's .env are needed.
set +x
set -euo pipefail
umask 077

# shellcheck source=scripts/backup.sh
source "$(dirname "$0")/backup.sh"
usage() {
  die "Usage: $0 install PROJECT | upgrade PROJECT /new/snapshot | rollback NEW_PROJECT /existing/snapshot"
}

action=${1:-}
project=${2:-}
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || usage
case "$action" in
  install) [[ $# == 2 ]] || usage ;;
  upgrade|rollback) [[ $# == 3 && $3 == /* && $3 != *:* ]] || usage ;;
  *) usage ;;
esac

root=$(cd "$(dirname "$0")/.." && pwd -P)
[[ $root != *:* ]] || die "Choose a release path without a colon."
[[ -z ${COMPOSE_FILE:-} && -z ${COMPOSE_ENV_FILES:-} ]] || die "Only the stock Compose stack is supported."
export COMPOSE_PROJECT_NAME="$project" COMPOSE_FILE="$root/compose.yaml" COMPOSE_PATH_SEPARATOR=:
export COMPOSE_COMPATIBILITY=0
local_image="$project-app"

check_unused() {
  local resources volumes images
  resources=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
  # Include manually created volumes with Compose's names, even with no labels.
  volumes=$(docker volume ls -q)
  images=$(docker image ls -q "$local_image:latest")
  if [[ -n $resources || -n $images ]] ||
      grep -Eq "^${project}_(database|objects|db-credentials|s3-credentials)$" <<< "$volumes"; then
    die "Use a fresh project name without existing containers, volumes or app image."
  fi
}

build_app() {
  # Build by ID. Don't replace the current project's image while building,
  # taking a snapshot or preparing the replacement.
  local tmp revision=${BRAIN_REVISION:-local}
  [[ $revision == local || $revision =~ ^[a-f0-9]{40}$ ]] ||
    die "Set BRAIN_REVISION to the full commit ID of the verified source release."
  tmp=$(mktemp -d)
  if ! docker build --load --target postgres --build-arg "BRAIN_REVISION=$revision" \
      --iidfile "$tmp/id" "$root"; then
    rm -rf "$tmp"
    die "Build failed. The installation was not changed."
  fi
  image=$(cat "$tmp/id")
  rm -rf "$tmp"
  [[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || die "Missing local image ID."
}

start_app() {
  local running
  docker image tag "$image" "$local_image"
  if ! docker compose up --no-deps --no-build --pull never -d --wait --wait-timeout 180 app ||
     ! running=$(docker compose ps -q app) || [[ -z $running ]] ||
     [[ $(docker inspect --format '{{.Image}}' "$running") != "$image" ]]; then
    docker compose stop app
    die "Could not verify the new app. Keep traffic paused. Preserve all volumes and the snapshot."
  fi
  echo "Healthy app in $project at $(docker compose port app 3000), image $image"
  echo "Verify owner sign-in, records, permissions and a file before enabling traffic."
}

image_checksum() {
  # Bind the selected ID to the archive, even if other images exist locally.
  cat "$snapshot/previous-image.txt" "$snapshot/previous-image.tar.gz" |
    if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi |
    awk '{print $1}'
}

case "$action" in
  install)
    check_unused
    build_app
    check_unused
    docker compose up --no-build -d --wait --wait-timeout 180 db storage
    start_app
    echo "Read the latest first-owner setup token privately with docker compose -p $project logs app."
    ;;
  upgrade)
    [[ ! -e $3 && ! -L $3 ]] || die "Use a new snapshot directory."
    running=$(docker compose ps -q app)
    [[ -n $running && $running != *$'\n'* ]] || die "Expected one running app."
    config=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$running")
    [[ $config == */compose.yaml && $config != *,* ]] || die "Use the stock Compose stack without overlays."
    previous=$(docker inspect --format '{{.Image}}' "$running")
    [[ $(docker image inspect --format '{{.Id}}' "$local_image") == "$previous" ]] ||
      die "The selected Compose image differs from the running app. Review the project before upgrading."
    build_app
    [[ $image != "$previous" ]] || die "This image is already running."
    begin_maintenance "$3"
    mkdir "$snapshot"
    mkdir "$snapshot/objects"
    # Save by ID so loading on another host can't retag an unrelated app.
    echo "$previous" > "$snapshot/previous-image.txt"
    docker image save "$previous" | gzip -1 > "$snapshot/previous-image.tar.gz"
    image_checksum > "$snapshot/previous-image.sha256"
    [[ $(docker compose ps -q app) == "$running" &&
       $(docker image inspect --format '{{.Id}}' "$local_image") == "$previous" ]] ||
      die "The selected app changed. Retry with a new snapshot."
    resume_app=yes
    docker compose stop app
    save_snapshot
    resume_app=no
    start_app
    ;;
  rollback)
    check_unused
    snapshot=$3
    for name in manifest.sha256 previous-image.txt previous-image.sha256 previous-image.tar.gz; do
      [[ -s $snapshot/$name && -f $snapshot/$name && ! -L $snapshot/$name ]] || die "Incomplete snapshot."
    done
    image=$(cat "$snapshot/previous-image.txt")
    digest=$(image_checksum)
    [[ $image =~ ^sha256:[0-9a-f]{64}$ && $digest =~ ^[0-9a-f]{64}$ &&
       $digest == "$(cat "$snapshot/previous-image.sha256")" ]] ||
      die "Invalid image ID or image archive checksum."
    docker image load -i "$snapshot/previous-image.tar.gz"
    docker image inspect "$image" >/dev/null
    check_unused
    docker image tag "$image" "$local_image"
    docker compose up --no-build -d --wait --wait-timeout 180 db storage
    bash "$root/scripts/restore.sh" "$snapshot"
    start_app
    ;;
esac
