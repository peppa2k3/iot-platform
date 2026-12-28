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
export COMPOSE_FILE="$PWD/docker-compose.yml:$PWD/tests/integration/compose.real.yml:$PWD/tests/integration/compose.managed.yml"
export TEST_API_URL="https://localhost:18443"
export TEST_MQTT_URL="mqtts://localhost:18883"
export TEST_ADMIN_PASSWORD="$(openssl rand -hex 24)"
export TEST_VIEWER_PASSWORD="$(openssl rand -hex 24)"
export TEST_DEVICE_PASSWORD="$(openssl rand -hex 24)"
export TEST_DEVICE2_PASSWORD="$(openssl rand -hex 24)"
export IOT_PROVISION_TOKEN="$(openssl rand -hex 32)"
export IOT_DYNSEC_PASSWORD="$(openssl rand -hex 32)"
export TEST_LEGACY_PASSWORD="$(openssl rand -hex 24)"
umask 077
cat > .env <<ENV
DOMAIN=ci.example.invalid
TRAEFIK_NETWORK=$TRAEFIK_NETWORK
TRAEFIK_ENTRYPOINT=websecure
TRAEFIK_CERTRESOLVER=ci
MONGO_PASSWORD=$(openssl rand -hex 24)
MONGO_APP_PASSWORD=$(openssl rand -hex 24)
MQTT_PASSWORD=$(openssl rand -hex 24)
MQTT_HOST=iot.techreview.io.vn
MQTT_BIND_ADDRESS=127.0.0.1
MQTT_PORT=18883
JWT_SECRET=$(openssl rand -hex 32)
ADMIN_USER=iot-admin
ADMIN_PASSWORD=$TEST_ADMIN_PASSWORD
COOKIE_SECURE=true
OFFLINE_AFTER_SEC=10
RETENTION_DAYS=1
LOG_LEVEL=warn
ENV
cleanup() {
  code=$?
  trap - EXIT
  [[ -z "${proxy_pid:-}" ]] || kill "$proxy_pid" 2>/dev/null || true
  [[ -z "${tlsdir:-}" ]] || rm -r -- "$tlsdir"
  if ((code != 0)); then
    # No raw inspect/env, dynsec JSON, broker payload, or config dump.
    for svc in mongo mosquitto api provisioner; do
      for id in $(docker compose ps -aq "$svc" 2>/dev/null); do
        docker inspect --format '{{.Name}} status={{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} restarts={{.RestartCount}}' "$id" || true
      done
    done
    # Sidecar health command uses only local URL/readiness and never includes a credential.
    for id in $(docker compose ps -aq provisioner 2>/dev/null); do
      docker inspect --format '{{range .State.Health.Log}}healthcheck exit={{.ExitCode}} output={{.Output}}{{println}}{{end}}' "$id" | sed -E 's/[a-fA-F0-9]{48,}/[redacted hex]/g' || true
    done
    for svc in mosquitto api provisioner; do
      docker compose logs --no-color --tail 20 "$svc" 2>&1 | python3 -c '
import os,re,sys
secrets=[v for k,v in os.environ.items() if ("PASSWORD" in k or "TOKEN" in k or "SECRET" in k) and len(v)>=8]
for line in sys.stdin:
    for value in secrets: line=line.replace(value,"[REDACTED]")
    if re.search(r"(password|private key|authorization|access.token|credential.*[{:])",line,re.I):
        print("[redacted potentially sensitive log line]")
        continue
    print(re.sub(r"(?i)[a-f0-9]{48,}","[redacted hex]",line),end="")
' || true
    done
  fi
  docker compose ps || true
  docker compose down -v --remove-orphans || true
  docker network rm "$TRAEFIK_NETWORK" >/dev/null 2>&1 || true
  # Leave config in place for local manual diagnosis. On GitHub-hosted runners
  # the entire disposable checkout is destroyed after the job.
  exit "$code"
}
trap cleanup EXIT
docker network create "$TRAEFIK_NETWORK" >/dev/null
# Test exact reviewed production broker/ACL/init material, without writing /etc
# or invoking an admin command on the runner. Fixtures keep a localhost CA.
python3 - <<'PYFIXTURE'
from pathlib import Path
from scripts import provision_real_iot as real
Path("mosquitto/config/mosquitto.conf").write_bytes(real.CONFIG)
Path("mosquitto/config/acl").write_bytes(real.ACL)
Path("mongo/init/01-app-user.js").write_bytes(real.MONGO_INIT)
PYFIXTURE
./scripts/init-mqtt.sh
# Re-running must preserve already-enrolled credentials and the same CA/cert.
certs_before="$(sha256sum mosquitto/certs/*.crt)"
./scripts/init-mqtt.sh
[[ "$(sha256sum mosquitto/certs/*.crt)" == "$certs_before" ]]
revision="${GITHUB_SHA:-$(git rev-parse HEAD)}"
# Attach provenance before building and test these exact image identities;
# publication must never rebuild or relabel after qualification.
common_labels=(--label org.opencontainers.image.source=https://github.com/peppa2k3/iot-platform
  --label "org.opencontainers.image.revision=$revision"
  --label org.opencontainers.image.version=1.4-owner-management)
docker build -f Dockerfile.real "${common_labels[@]}" --label io.github.peppa2k3.iot-platform.role=app -t iot-real-app:test .
docker build "${common_labels[@]}" --label io.github.peppa2k3.iot-platform.role=provisioner -t iot-provisioner:test provisioner
# Emulate legacy credential migration, preserving the pinned image's $7$ hash.
python3 - <<'PY_LEGACY'
import os
from scripts.provision_mqtt import compose_settings,install_password
image,_,_=compose_settings()
install_password(image,"add","legacy-ci-01",os.environ["TEST_LEGACY_PASSWORD"])
PY_LEGACY
mkdir -m 700 mosquitto/dynsec
sudo cat mosquitto/config/passwd | python3 -c '
import os,sys
from scripts.migrate_dynsec import config_bytes
sys.stdout.buffer.write(config_bytes(sys.stdin.buffer.read(),os.environ["IOT_DYNSEC_PASSWORD"]))
' > mosquitto/dynsec/dynamic-security.json
# Dynamic security writes atomically; seed a disposable named data volume rather
# than bind mounting a single mutable JSON inode.
docker compose create --no-build
docker run --rm --network none --user 0:0 --entrypoint sh \
  -v "${COMPOSE_PROJECT_NAME}_mqtt:/data" -v "$PWD/mosquitto/dynsec:/seed:ro" \
  eclipse-mosquitto:2@sha256:fa12172a051310efe5bcb7a6a11b77bd5faacb82cbacd7742aa758bf024fd8e4 \
  -ec 'cp /seed/dynamic-security.json /data/dynamic-security.json; chown 1883:1883 /data/dynamic-security.json; chmod 600 /data/dynamic-security.json'
docker compose up -d --no-build --wait --wait-timeout 420
# Prove the shared network really advertises the misleading aliases, then
# verify the dual-homed application sees only legitimate IPs for qualified names.
db_id=$(docker compose ps -q mongo)
broker_id=$(docker compose ps -q mosquitto)
decoy_id=$(docker compose ps -q dns-collision)
db_ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$db_id")
broker_ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$broker_id")
decoy_ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$decoy_id")
docker compose exec -T dns-collision node -e '
const {lookup}=require("node:dns").promises;const assert=require("node:assert/strict");
(async()=>{for(const name of ["mongo","mosquitto"])assert.equal((await lookup(name)).address,process.argv[1]);console.log("PASS: conflicting shared-network aliases exist");})().catch(e=>{console.error(e);process.exitCode=1;});
' "$decoy_ip"
docker compose exec -T api node -e '
const {lookup}=require("node:dns").promises;const assert=require("node:assert/strict");
(async()=>{for(const [name,expected] of [["infra-iot-platform-real-v1-mongo-1",process.argv[1]],["infra-iot-platform-real-v1-mosquitto-1",process.argv[2]]]){
  assert.deepEqual((await lookup(name,{all:true})).map(x=>x.address),[expected]);
}
for(const name of ["mongo","mosquitto"]){console.log("Generic alias",name,(await lookup(name,{all:true})).map(x=>x.address).join(","));}
console.log("PASS: qualified endpoints resolve only to private services despite misleading shared aliases");
})().catch(e=>{console.error(e);process.exitCode=1;});
' "$db_ip" "$broker_ip"
sidecar_id=$(docker compose ps -q provisioner)
[[ "$(docker inspect --format '{{json .NetworkSettings.Networks}}' "$sidecar_id" | python3 -c 'import json,sys; print(" ".join(json.load(sys.stdin)))')" = "${COMPOSE_PROJECT_NAME}_default" ]]
[[ "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$sidecar_id")" = true ]]
[[ "$(docker inspect --format '{{.Config.User}}' "$sidecar_id")" = 10001:10001 ]]
[[ "$(docker inspect --format '{{json .Mounts}}' "$sidecar_id" | python3 -c 'import json,sys; print(" ".join(m["Destination"] for m in json.load(sys.stdin)))')" = /run/iot/ca.crt ]]
docker compose exec -T api node -e '
(async()=>{const r=await fetch("http://infra-iot-platform-real-v1-provisioner-1:8091/v1/devices",{signal:AbortSignal.timeout(5000)});if(r.status!==401&&r.status!==403)throw Error("unauthenticated provisioning request unexpectedly accepted");console.log("PASS: sidecar private network, read-only and no privileged mounts, anonymous RPC denied")})().catch(()=>{process.exitCode=1})
'
tlsdir=$(mktemp -d)
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout "$tlsdir/key.pem" -out "$tlsdir/cert.pem" 2>/dev/null
export NODE_EXTRA_CA_CERTS="$tlsdir/cert.pem"
node tests/integration/tls-proxy.mjs "$tlsdir/key.pem" "$tlsdir/cert.pem" &
proxy_pid=$!
for _ in {1..30}; do curl -fsS --cacert "$tlsdir/cert.pem" "$TEST_API_URL/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS --cacert "$tlsdir/cert.pem" "$TEST_API_URL/api/health" >/dev/null
# Credentials are ephemeral; ensure no shell tracing is enabled.

export TEST_REAL=1 TEST_ADMIN_USER=iot-admin
export CHROMIUM_PATH="$(command -v google-chrome-stable || command -v google-chrome || true)"
if [[ -z "$CHROMIUM_PATH" ]]; then
  (cd web && npx playwright install --with-deps chromium)
fi
node tests/integration/browser-real.mjs
node tests/integration/owner-lifecycle.mjs
# Database backup/restore drill in the disposable DB container, never production.
docker compose exec -T mongo sh -ec '
  umask 077
  mongodump --quiet --username iot --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db iot --archive=/tmp/ci-backup.archive
  mongorestore --quiet --username iot --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive=/tmp/ci-backup.archive --nsFrom="iot.*" --nsTo="iot_ci_restored.*"
  mongosh --quiet --username iot --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "const original=db.getSiblingDB(\"iot\"); const restored=db.getSiblingDB(\"iot_ci_restored\"); for(const name of [\"users\",\"devices\",\"telemetries\",\"commands\"]) {const n=original.getCollection(name).countDocuments(); if(!n||n!==restored.getCollection(name).countDocuments()) quit(1); } print(\"PASS: backup restored users, devices, telemetry and commands\")"
  rm /tmp/ci-backup.archive
'
# Report runtime measurements without exporting configuration/secrets.
docker stats --no-stream --format "{{.Name}}: CPU={{.CPUPerc}} RAM={{.MemUsage}}" $(docker compose ps -q)
for service in mongo mosquitto api provisioner; do
  id=$(docker compose ps -q "$service")
  docker inspect --format '{{.Name}} OOM={{.State.OOMKilled}} restarts={{.RestartCount}} mem={{.HostConfig.Memory}} cpu={{.HostConfig.NanoCpus}}' "$id"
  [[ "$(docker inspect --format '{{.State.OOMKilled}}:{{.RestartCount}}' "$id")" = false:0 ]]
  case "$service" in
    mongo) expected=536870912:150000000 ;;
    mosquitto) expected=67108864:100000000 ;;
    api) expected=201326592:150000000 ;;
    provisioner) expected=67108864:50000000 ;;
  esac
  [[ "$(docker inspect --format '{{.HostConfig.Memory}}:{{.HostConfig.NanoCpus}}' "$id")" = "$expected" ]]
done
# Inspect actual published bindings. Compose's "port" command can return a
# placeholder for a merely EXPOSE'd container port, which is not host exposure.
for service in mongo mosquitto api provisioner; do
  id=$(docker compose ps -q "$service")
  python3 - "$service" "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$id")" "$(docker inspect --format '{{json .NetworkSettings.Ports}}' "$id")" <<'PY_PORTS'
import json, sys
service, requested, actual = sys.argv[1:]
expected = {
    "mongo": {},
    "provisioner": {},
    "mosquitto": {"8883/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18883"}]},
    "api": {"8080/tcp": [{"HostIp": "127.0.0.1", "HostPort": "18080"}]},
}[service]
for name, raw in (("requested", requested), ("actual", actual)):
    ports = json.loads(raw)
    # A null value marks an exposed-only (never published) container port.
    published = {port: bindings for port, bindings in (ports or {}).items() if bindings}
    print(f"{service} {name} published ports: {json.dumps(published, sort_keys=True)}")
    if published != expected:
        raise SystemExit(f"Unexpected {name} host exposure for {service}")
PY_PORTS
done
printf '%s\n' 'PASS: exact loopback published-port allowlist; no Mongo, internal MQTT or API 3000 exposure'
# Bind the passing fixture to the actual running image config identities.
app_image_id="$(docker image inspect iot-real-app:test --format '{{.Id}}')"
provisioner_image_id="$(docker image inspect iot-provisioner:test --format '{{.Id}}')"
[[ "$app_image_id" =~ ^sha256:[a-f0-9]{64}$ && "$provisioner_image_id" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$app_image_id" != "$provisioner_image_id" ]]
[[ "$(docker inspect --format '{{.Image}}' "$(docker compose ps -q api)")" = "$app_image_id" ]]
[[ "$(docker inspect --format '{{.Image}}' "$(docker compose ps -q provisioner)")" = "$provisioner_image_id" ]]
printf 'Tested app image ID: %s\nTested provisioner image ID: %s\n' "$app_image_id" "$provisioner_image_id"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  printf 'app_image_id=%s\nprovisioner_image_id=%s\n' "$app_image_id" "$provisioner_image_id" >> "$GITHUB_OUTPUT"
fi
