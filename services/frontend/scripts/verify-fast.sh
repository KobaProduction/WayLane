#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
command -v bun >/dev/null || { echo "Bun is required" >&2; exit 2; }
bun install --frozen-lockfile

bun test scripts/fsd-boundaries.test.mjs scripts/fsd-quality.test.mjs scripts/check-operator-locales.test.mjs
# Workspace vendor packages export their emitted JavaScript, which the unit tests load.
bun run build:vendor-kits
bun test vendor/core-kit/tests vendor/wireguard-config-kit/tests vendor/xray-config-kit/tests
bun test src
echo "WayLane frontend fast verification passed (tooling/vendor/app units)."
