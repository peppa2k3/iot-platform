#!/bin/sh
# ./scripts/add-device.sh esp32-01 'matkhau'
set -eu
echo "$1" | grep -Eq '^[a-z0-9-]{3,32}$' || { echo "ID không hợp lệ"; exit 1; }
[ "$1" != backend ] || exit 1
docker compose exec -T mosquitto mosquitto_passwd -b /mosquitto/config/passwd "$1" "$2"
docker compose restart mosquitto
