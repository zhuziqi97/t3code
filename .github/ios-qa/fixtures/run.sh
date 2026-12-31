#!/bin/bash
set -eu
umask 077
exec python3 -B "$(dirname "$0")/business.py" "$@"
