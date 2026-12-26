#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
# Intentionally refuse running over an existing local stack/config.
if [[ -e .env || -e mosquitto/config/passwd || -d mosquitto/certs ]]; then
  echo "Integration requires a clean disposable checkout" >&2
  exit 1
fi
export COMPOSE_PROJECT_NAME="iotci-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}-$$"
export TRAEFIK_NETWORK="$COMPOSE_PROJECT_NAME-proxy"
export COMPOSE_FILE="$PWD/docker-compose.yml:$PWD/tests/integration/compose.ci.yml"
export TEST_API_URL="http://127.0.0.1:18080"
export TEST_MQTT_URL="mqtts://localhost:18883"
export TEST_ADMIN_PASSWORD="$(openssl rand -hex 24)"
export TEST_VIEWER_PASSWORD="$(openssl rand -hex 24)"
export TEST_DEVICE_PASSWORD="$(openssl rand -hex 24)"
export TEST_DEVICE2_PASSWORD="$(openssl rand -hex 24)"
umask 077
cat > .env <<ENV
DOMAIN=ci.example.invalid
TRAEFIK_NETWORK=$TRAEFIK_NETWORK
TRAEFIK_ENTRYPOINT=websecure
TRAEFIK_CERTRESOLVER=ci
MONGO_PASSWORD=$(openssl rand -hex 24)
MONGO_APP_PASSWORD=$(openssl rand -hex 24)
MQTT_PASSWORD=$(openssl rand -hex 24)
MQTT_HOST=localhost
MQTT_BIND_ADDRESS=127.0.0.1
MQTT_PORT=18883
JWT_SECRET=$(openssl rand -hex 32)
ADMIN_USER=admin
ADMIN_PASSWORD=$TEST_ADMIN_PASSWORD
COOKIE_SECURE=false
OFFLINE_AFTER_SEC=10
RETENTION_DAYS=1
LOG_LEVEL=warn
ENV
cleanup() {
  code=$?
  trap - EXIT
  docker compose ps || true
  docker compose down -v --remove-orphans || true
  docker network rm "$TRAEFIK_NETWORK" >/dev/null 2>&1 || true
  # Leave config in place for local manual diagnosis. On GitHub-hosted runners
  # the entire disposable checkout is destroyed after the job.
  exit "$code"
}
trap cleanup EXIT
docker network create "$TRAEFIK_NETWORK" >/dev/null
./scripts/init-mqtt.sh
# Re-running must preserve already-enrolled credentials and the same CA/cert.
certs_before="$(sha256sum mosquitto/certs/*.crt)"
./scripts/init-mqtt.sh
[[ "$(sha256sum mosquitto/certs/*.crt)" == "$certs_before" ]]
docker compose up -d --build --wait --wait-timeout 180
# Credentials are ephemeral; ensure no shell tracing is enabled.
printf "%s\n" "$TEST_DEVICE_PASSWORD" | ./scripts/add-device.sh esp-ci-01 --password-stdin
node tests/integration/scenario.mjs
