#!/usr/bin/env bash
# Each test owns a fresh installation. Never consume the user's setup token.
set +x
set -euo pipefail
cd "$(dirname "$0")/.."
unset COMPOSE_FILE COMPOSE_ENV_FILES
unset GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET X_CLIENT_ID X_CLIENT_SECRET SMTP_URL SMTP_FROM
export COMPOSE_DISABLE_ENV_FILE=1 PUBLIC_ORIGIN='' BRAIN_PORT=0
COMPOSE_PROJECT_NAME="brain-clients-$(node -p 'crypto.randomUUID()')"
export COMPOSE_PROJECT_NAME
cleanup() {
  docker compose down --volumes --rmi local
}
trap cleanup EXIT
docker compose build app
for suite in headless mcp-live browser; do
  PUBLIC_ORIGIN=''
  if [[ $suite == headless ]]; then PUBLIC_ORIGIN=https://brain.example.test/; fi
  docker compose up --detach --no-build --wait --wait-timeout 180
  BASE_URL="http://$(docker compose port app 3000)"
  SETUP_TOKEN=$(docker compose logs --no-color --no-log-prefix app | awk '/First owner setup token:/ { token=$NF } END { print token }')
  BASE_URL="$BASE_URL" SETUP_TOKEN="$SETUP_TOKEN" node --test "tests/$suite.mjs"
  unset SETUP_TOKEN
  if [[ $suite != browser ]]; then docker compose down --volumes; fi
done
