"""Checkout-local TimescaleDB. No system PostgreSQL service or external DSN."""
import hashlib
import os
import re
import secrets
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
STATE = HERE.parents[1] / ".runtime" / "local-dev" / "timescaledb"
PASSWORD = STATE / "password"
DATA = STATE / "data"


def owner_credentials(runtime: Path) -> Path:
    return runtime / "timescaledb" / "owner-credentials.json"


def _password() -> str:
    paths = (STATE.parent.parent, STATE.parent, STATE, PASSWORD, DATA)
    if any(path.is_symlink() for path in paths):
        raise SystemExit("Unsafe local database path")
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not PASSWORD.exists():
        if DATA.exists() and any(DATA.iterdir()):
            raise SystemExit("Restore the local database password before starting this cluster")
        with os.fdopen(os.open(PASSWORD, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as out:
            out.write(secrets.token_hex(32))
    return PASSWORD.read_text(encoding="ascii").strip()


def _checkout_key(path: str) -> str:
    # Docker Desktop can report the same checkout as a Windows or WSL path.
    path = path.replace(chr(92), "/").rstrip("/")
    drive = re.match(r"^(?:/mnt/([a-zA-Z])|([a-zA-Z]):)/", path)
    if drive:
        return (next(filter(None, drive.groups())) + ":/" + path[drive.end():]).casefold()
    return path


def _project() -> str:
    directory = _checkout_key(str(HERE))
    # Adopt only an existing local cluster owned by this exact checkout.
    legacy = "waylane-local-timescaledb"
    paths = subprocess.check_output([
        "docker", "ps", "-a", "--filter", f"label=com.docker.compose.project={legacy}",
        "--filter", "label=com.docker.compose.service=database",
        "--format", '{{.Label "com.docker.compose.project.working_dir"}}',
    ], text=True)
    if any(_checkout_key(path) == directory for path in paths.splitlines()):
        return legacy
    return "waylane-local-" + hashlib.sha256(directory.encode()).hexdigest()[:16]


def _compose(*args: str, capture=False) -> str:
    env = {**os.environ, "WAYLANE_LOCAL_DB_PASSWORD": _password()}
    result = subprocess.run(
        ["docker", "compose", "-p", _project(), "-f", str(HERE / "timescaledb.compose.yaml"), *args],
        env=env, check=True, text=True, capture_output=capture,
    )
    return result.stdout.strip() if capture else ""


def local_dsn(*, direct: bool = False) -> str:
    endpoint = ("database", "5432") if direct else ("pgbouncer", "6432")
    address = _compose("port", *endpoint, capture=True)
    match = re.fullmatch(r"127[.]0[.]0[.]1:([1-9][0-9]{3,4})", address)
    if not match or not 1024 <= int(match[1]) <= 65535:
        raise RuntimeError("Unexpected TimescaleDB port binding")
    return f"postgresql+asyncpg://waylane_local:{_password()}@{address}/waylane_local"


def database(action: str) -> None:
    services = ["database", "pgbouncer"]
    args = {"start": ["up", "-d", "--wait", *services], "stop": ["stop", *services], "status": ["ps", *services]}
    _compose(*args[action])


def verify_database() -> None:
    sql = """SELECT EXISTS (SELECT 1 FROM admins WHERE username='waylane_local_admin')
        AND (SELECT count(*) FROM timescaledb_information.hypertables
             WHERE hypertable_schema='public' AND hypertable_name LIKE 'node_agent_%_hours') >= 3;
        SELECT source_config_id, source_config_revision FROM node_agent_blazecore_profiles LIMIT 0"""
    result = _compose("exec", "-T", "database", "psql", "-U", "waylane_local", "-At",
                      "-v", "ON_ERROR_STOP=1", "-c", sql, capture=True)
    if result != "t":
        raise RuntimeError("Missing local owner or TimescaleDB history")


def disposable_dsn() -> str:
    """One temporary Compose project per test run, with no development volume."""
    import atexit

    password = secrets.token_hex(32)
    project = "waylane-tests-" + secrets.token_hex(8)
    env = dict(os.environ, WAYLANE_LOCAL_DB_PASSWORD="unused", WAYLANE_TEST_DB_PASSWORD=password)
    args = ["docker", "compose", "-p", project, "-f", str(HERE / "timescaledb.compose.yaml"), "--profile", "test"]
    atexit.register(subprocess.run, [*args, "down"], env=env)
    subprocess.run([*args, "up", "-d", "--wait", "testdb"], env=env, check=True)
    endpoint = subprocess.check_output([*args, "port", "testdb", "5432"], env=env, text=True).strip()
    return f"postgresql+asyncpg://waylane_ci:{password}@{endpoint}/waylane_ci"


if __name__ == "__main__":
    if sys.argv[1] == "test":
        env = dict(os.environ, WAYLANE_TEST_POSTGRES_DSN=disposable_dsn())
        raise SystemExit(subprocess.run(
            [sys.executable, "-m", "pytest", *sys.argv[2:]], cwd=HERE.parents[1] / "services/backend", env=env,
        ).returncode)
    database(sys.argv[1])
