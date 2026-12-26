#!/bin/sh
# Generate broker TLS and backend credential files once, safely re-runnable.
set -eu
exec python3 "$(dirname "$0")/provision_mqtt.py" init "$@"
