#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND_PORT="${WAYLANE_LOCAL_DEV_BACKEND_PORT:-8321}"
[[ "$BACKEND_PORT" =~ ^[1-9][0-9]{3,4}$ ]] &&
  (( BACKEND_PORT >= 1024 && BACKEND_PORT <= 65535 )) || {
  echo "Invalid private backend port" >&2
  exit 2
}
# Only the repository-owned local TimescaleDB database is accepted.
RUNTIME="$ROOT/.runtime/local-dev"
[[ ! -L "$ROOT/.runtime" && ! -L "$RUNTIME" ]] || { echo "Symlinked runtime refused" >&2; exit 2; }
umask 077
cd "$ROOT/services/backend"
SQLALCHEMY_DATABASE_URL="$(PYTHONPATH="$ROOT/scripts/local-dev" .venv/bin/python -c 'from timescaledb import local_dsn; print(local_dsn())')"
SQLALCHEMY_MIGRATION_DATABASE_URL="$(PYTHONPATH="$ROOT/scripts/local-dev" .venv/bin/python -c 'from timescaledb import local_dsn; print(local_dsn(direct=True))')"
export SQLALCHEMY_DATABASE_URL SQLALCHEMY_MIGRATION_DATABASE_URL
export NATS_ENABLED=false
export TESTING=false
export ROLE=all-in-one
export UVICORN_WORKERS=1
export DOCS=true
export OTEL_SDK_DISABLED=true
SQLALCHEMY_DATABASE_URL="$SQLALCHEMY_MIGRATION_DATABASE_URL" WAYLANE_LOCAL_DEV_BOOTSTRAP=yes PYTHONPATH=. .venv/bin/python "$ROOT/scripts/local-dev/bootstrap.py"
# Local-only synthetic Fernet vault, separate from every Coolify/production key.
# It remains in the ignored isolated fixture, never in Git or command output.
VAULT_FILE="$RUNTIME/vault.key"
if [[ ! -e "$VAULT_FILE" ]]; then
  .venv/bin/python - "$VAULT_FILE" <<'PYVAULT'
import os, sys
from cryptography.fernet import Fernet
fd=os.open(sys.argv[1],os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,'w',encoding='ascii') as output:
    output.write(Fernet.generate_key().decode('ascii'))
PYVAULT
fi
[[ -f "$VAULT_FILE" && ! -L "$VAULT_FILE" ]] || exit 1
export WAYLANE_TLS_SECRET_KEY="$(< "$VAULT_FILE")"
# Run the actual application lifespan, including local scheduler and service
# initialization; only synthetic local data and loopback backend are available.
exec .venv/bin/uvicorn app.app_factory:create_app --factory --host 127.0.0.1 --port "$BACKEND_PORT" --no-access-log --lifespan on
