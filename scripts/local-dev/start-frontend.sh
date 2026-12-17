#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND_PORT="${WAYLANE_LOCAL_DEV_BACKEND_PORT:-8321}"
FRONTEND_PORT="${WAYLANE_LOCAL_DEV_FRONTEND_PORT:-5174}"
for PORT in "$BACKEND_PORT" "$FRONTEND_PORT"; do
  [[ "$PORT" =~ ^[1-9][0-9]{3,4}$ ]] &&
    (( PORT >= 1024 && PORT <= 65535 )) || {
    echo "Invalid local development port" >&2
    exit 2
  }
done
[[ "$BACKEND_PORT" != "$FRONTEND_PORT" ]] || { echo "Local ports must be different" >&2; exit 2; }
cd "$ROOT/services/frontend"
# Vite HMR is reachable from the separate Playwright container via a private
# interface, never the wildcard or any public address.
HOST="${WAYLANE_LOCAL_DEV_HOST:-127.0.0.1}"
python3 - "$HOST" <<'PYHOST'
import ipaddress, sys
try:
    address = ipaddress.ip_address(sys.argv[1])
except ValueError:
    raise SystemExit("Local development host must be a literal private IPv4 address")
if address.version != 4 or not address.is_private or address.is_unspecified:
    raise SystemExit("Local development host must be a private IPv4 address (or loopback)")
PYHOST
export WAYLANE_LOCAL_DEV_API="http://127.0.0.1:${BACKEND_PORT}"
export VITE_BASE_API='/'
export BASE_URL='/'
exec bun run dev -- --host "$HOST" --port "$FRONTEND_PORT" --strictPort
