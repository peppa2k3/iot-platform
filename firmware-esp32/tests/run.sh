#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
build(){ g++ -std=gnu++11 -Wall -Wextra -Werror -I../src -I"${CJSON_INCLUDE:-/usr/include/cjson}" "$@" -l:libcjson.so.1 -o "$temp/check"; }
for target in ESP32 ESP32S2 ESP32C3 ESP32S3 ESP32S3_N16R8; do
  flags=("-DCONFIG_IDF_TARGET_${target%_N16R8}")
  if [[ "$target" == *_N16R8 ]];then flags+=("-DN16R8");fi
  for app in ENVIRONMENT RELAY; do
    build "${flags[@]}" "-DAPP_$app" wire.cpp
    "$temp/check" | node contract.mjs
  done
done
build -DCONFIG_IDF_TARGET_ESP32 -DAPP_CAMERA wire.cpp
"$temp/check" | node contract.mjs
audio=(-DCONFIG_IDF_TARGET_ESP32S3 -DN16R8 -DAPP_AUDIO)
build "${audio[@]}" wire.cpp
"$temp/check" | node contract.mjs
build "${audio[@]}" -I../../firmware-s3-audio/test_native/mock audio.cpp
"$temp/check"
build "${audio[@]}" -Imock -I../../firmware-s3-audio/test_native/mock media.cpp
"$temp/check"
python3 -B installer_test.py
python3 -B discovery.py
