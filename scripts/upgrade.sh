#!/usr/bin/env bash
# Upgrade the application from the selected release, leaving DB and S3 services in place.
set -euo pipefail
# shellcheck source=scripts/backup.sh
source "$(dirname "$0")/backup.sh"

[[ $# == 1 && $1 == /* && ! -e $1 ]] ||
  die "Usage: bun run upgrade /absolute/path/to/new-backup-directory"
begin_maintenance "$@"
running=$(docker compose ps -q app)
[[ -n $running && $running != *$'\n'* ]] || die "Select a running single-app Compose installation."
previous=$(docker inspect --format '{{.Image}}' "$running")
echo "Current app image: $previous"
echo "Building the release in $PWD"
docker compose build app
[[ $(docker compose ps -q app) == "$running" ]] || die "The running application changed during the build."
mkdir "$snapshot" || die "Use a fresh snapshot directory with an existing parent."
mkdir "$snapshot/objects"
echo "$previous" > "$snapshot/previous-image.txt"

# A failed backup can safely resume the original container. After the new app
# starts, its migrations may require a full restore to run an earlier release.
resume_app=yes
docker compose stop app
save_snapshot
resume_app=no
if ! docker compose up --no-deps --no-build -d --wait --wait-timeout 180 app; then
  docker compose stop app
  die "Upgrade failed. Keep traffic paused. See 'Back up and upgrade' in README.md and snapshot $snapshot."
fi
echo "Application is healthy. Verify an owner login, a record and a file before resuming traffic."
