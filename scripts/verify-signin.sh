#!/usr/bin/env bash
# Disposable integration test. Requires OpenSSL and Docker Compose v2.24+.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

unset COMPOSE_ENV_FILES SETUP_TOKEN GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET X_CLIENT_ID X_CLIENT_SECRET SMTP_FROM SMTP_URL
export COMPOSE_DISABLE_ENV_FILE=1 PUBLIC_ORIGIN=https://brain.example.test BRAIN_PORT=0
mkdir -p .cache
scratch=$(mktemp -d "$PWD/.cache/signin.XXXXXXXX")
COMPOSE_PROJECT_NAME="brain-signin-$(openssl rand -hex 10)"
export COMPOSE_PROJECT_NAME
export COMPOSE_FILE="$PWD/compose.yaml:$scratch/fixture.yaml" COMPOSE_PATH_SEPARATOR=:

cleanup() {
  local status=$?
  trap - EXIT
  if [[ -f $scratch/fixture.yaml ]]; then
    docker compose down --volumes --rmi local >/dev/null 2>&1 || status=1
  fi
  rm -rf "$scratch"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# Only the disposable container trusts this certificate. The private key is
# passed directly to the test and is never mounted into the app or its image.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 \
  -addext 'subjectAltName=IP:127.0.0.1,DNS:oauth2.googleapis.com,DNS:www.googleapis.com,DNS:api.x.com' \
  -keyout "$scratch/key.pem" -out "$scratch/cert.pem" 2>/dev/null
chmod 444 "$scratch/cert.pem"

cat > "$scratch/fixture.yaml" <<YAML
services:
  app:
    ports: !reset []
    sysctls:
      net.ipv4.ip_unprivileged_port_start: "0"
    extra_hosts:
      - "oauth2.googleapis.com=127.0.0.1"
      - "www.googleapis.com=127.0.0.1"
      - "api.x.com=127.0.0.1"
    volumes:
      - "$scratch/cert.pem:/run/signin-test.crt:ro"
    environment:
      NODE_EXTRA_CA_CERTS: /run/signin-test.crt
      GOOGLE_CLIENT_ID: google-test-client
      GOOGLE_CLIENT_SECRET: google-test-secret
      X_CLIENT_ID: x-test-client
      X_CLIENT_SECRET: x-test-secret
      SMTP_FROM: signin@example.test
      SMTP_URL: smtps://127.0.0.1:1465
networks:
  default:
    internal: true
  backend:
    internal: true
YAML

echo 'Building an isolated Brain installation for sign-in tests'
docker compose build --quiet app >/dev/null
# Exclude startup output, including first-owner credentials, from CI logs.
docker compose up -d --wait --wait-timeout 180 --no-build >/dev/null 2>&1 || {
  echo 'Sign-in stack failed to start' >&2
  docker compose ps
  exit 1
}
app=$(docker compose ps -q app)
networks=$(docker inspect -f '{{range $n, $_ := .NetworkSettings.Networks}}{{$n}} {{end}}' "$app")
[[ -n $networks && $(docker inspect -f '{{len .HostConfig.PortBindings}}' "$app") == 0 ]]
for net in $networks; do
  [[ $(docker network inspect -f '{{.Internal}}' "$net") == true ]]
done
setup=$(docker compose logs --no-color --no-log-prefix app |
  awk '/First owner setup token:/ { value=$NF } END { print value }')
[[ -n $setup ]] || { echo 'Missing disposable setup token' >&2; exit 1; }
SETUP_TOKEN="$setup" TEST_TLS_KEY="$(cat "$scratch/key.pem")" \
  docker compose exec -T -e SETUP_TOKEN -e TEST_TLS_KEY app node --input-type=module - < tests/signin-live.mjs
