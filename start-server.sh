#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
export DEV_OTP="${DEV_OTP:-1}"
exec python3 server/main.py "$@"
