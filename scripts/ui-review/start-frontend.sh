#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT/services/frontend"
# Vite HMR is reachable from the separate Playwright container via a private
# interface, never the wildcard or any public address.
HOST="${WAYLANE_UI_REVIEW_HOST:-127.0.0.1}"
python3 - "$HOST" <<'PYHOST'
import ipaddress, sys
try:
    address = ipaddress.ip_address(sys.argv[1])
except ValueError:
    raise SystemExit("UI review host must be a literal private IPv4 address")
if address.version != 4 or not address.is_private or address.is_unspecified:
    raise SystemExit("UI review host must be a private IPv4 address (or loopback)")
PYHOST
export WAYLANE_UI_REVIEW_API='http://127.0.0.1:8321'
export VITE_BASE_API='/'
export BASE_URL='/'
exec bun run dev -- --host "$HOST" --port 5174 --strictPort
