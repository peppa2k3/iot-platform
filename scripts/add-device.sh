#!/bin/sh
# Prompt without echo; automation can use --password-stdin.
set -eu
exec python3 "$(dirname "$0")/provision_mqtt.py" add "$@"
