#!/bin/sh
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
build(){ g++ -std=c++11 -Wall -Wextra -Werror -Imock "$@"; }
build signal.cpp -o "$tmp/unit"
"$tmp/unit"
build flow.cpp -o "$tmp/check"
"$tmp/check"
build -DAUDIO_TEST flow.cpp -o "$tmp/audio"
"$tmp/audio" > "$tmp/log"
for expected in "matches 5/5" "matches 0/1" "MIC slot1 AC ACTIVITY" "PLAY x4" "gapMax=120ms" "TX FAIL" "RX FAIL"; do
 grep -F "$expected" "$tmp/log" || { cat "$tmp/log"; exit 1; }
done
build network.cpp -o "$tmp/network"
python3 -B flash.py
python3 -B provision.py > "$tmp/frame"
"$tmp/network" < "$tmp/frame" > "$tmp/wire"
node contract.mjs < "$tmp/wire"
