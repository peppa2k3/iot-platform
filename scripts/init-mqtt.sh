#!/bin/sh
# Chạy 1 lần: tạo CA, chứng chỉ broker và user backend
set -eu
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
[ -f mosquitto/certs/ca.crt ] && { echo "Đã khởi tạo"; exit 1; }
cd mosquitto/certs
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=iot-ca -keyout ca.key -out ca.crt
openssl req -newkey rsa:2048 -nodes -subj "/CN=$MQTT_HOST" -keyout server.key -out server.csr
printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$MQTT_HOST" >ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 825 -extfile ext -out server.crt
rm server.csr ext
cd ../..
docker run --rm -v "$PWD/mosquitto:/m" -e P="$MQTT_PASSWORD" eclipse-mosquitto:2 sh -c \
 'mosquitto_passwd -b -c /m/config/passwd backend "$P" && chown 1883:1883 /m/config/passwd /m/certs/server.key && chmod 600 /m/config/passwd /m/certs/server.key'
