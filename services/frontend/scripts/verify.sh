#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
command -v bun >/dev/null || { echo "Bun is required" >&2; exit 2; }
bun install --frozen-lockfile
bun run lint:architecture
bun test scripts/fsd-boundaries.test.mjs scripts/fsd-quality.test.mjs scripts/check-operator-locales.test.mjs
bun run lint:quality
bun run build:vendor-kits
bun test vendor/core-kit/tests vendor/wireguard-config-kit/tests vendor/xray-config-kit/tests
# UI regressions have their own contracts; the vendor tests alone do not cover the application.
bun test src

# The default gate runs the project's pinned TypeScript 5 compiler.
# The low-memory native gate is intended for 2 GiB development containers;
# GitHub Actions still runs the standard compiler before accepting the result.
if [[ "${WAYLANE_LOW_MEMORY_TYPECHECK:-0}" == "1" ]]; then
  cp tsconfig.app.json tsconfig.app.native.tmp.json
  cp tsconfig.node.json tsconfig.node.native.tmp.json
  trap 'rm -f tsconfig.app.native.tmp.json tsconfig.node.native.tmp.json' EXIT
  sed -i '/"baseUrl":/d' tsconfig.app.native.tmp.json tsconfig.node.native.tmp.json
  sed -i '/"skipLibCheck": true,/a\    "types": ["node", "bun"],' tsconfig.app.native.tmp.json
  command -v bun >/dev/null
  export GOMAXPROCS=1
  # Prefer an existing pinned native tsgo executable where the container
  # cannot afford the extra resident memory of the Bun package runner.
  # This still executes the identical official compiler and all checks.
  if [[ -n "${WAYLANE_TSGO_BINARY:-}" ]]; then
    test -x "$WAYLANE_TSGO_BINARY"
    version="$("$WAYLANE_TSGO_BINARY" --version)"
    if [[ "$version" != "Version 7.0.0-dev.20260707.2" ]]; then
      echo "Unexpected native TypeScript version: $version" >&2
      exit 2
    fi
    for cfg in tsconfig.app.native.tmp.json tsconfig.node.native.tmp.json; do
      "$WAYLANE_TSGO_BINARY" --singleThreaded --checkers 1 -p "$cfg" --noEmit
    done
  else
    for cfg in tsconfig.app.native.tmp.json tsconfig.node.native.tmp.json; do
      bun x --package @typescript/native-preview@7.0.0-dev.20260707.2 \
        tsgo --singleThreaded --checkers 1 -p "$cfg" --noEmit
    done
  fi
else
  bun run typecheck
fi

# Keep the literal browser base URL when Git for Windows calls native Bun.
MSYS2_ENV_CONV_EXCL=VITE_BASE_API VITE_BASE_API=/ bun run build
echo "WayLane frontend verification passed (types/build)."
