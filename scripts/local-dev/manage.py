#!/usr/bin/env python3
"""Manage WayLane standalone local backend and live frontend development.

Run real application APIs and business logic against private SQLite; never contact live infra.
Only two configured, scoped local ports and the repository-owned ignored runtime are used.
"""

from __future__ import annotations

import argparse
import base64
import fcntl
import ipaddress
import json
import os
import re
import shutil
import signal
import socket
import sqlite3
import stat
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / ".runtime/local-dev"
LOGS = STATE / "logs"
BACKEND = ROOT / "services/backend"
FRONTEND = ROOT / "services/frontend"
BACKEND_PORT = 8321
FRONTEND_PORT = 5174


class LocalError(RuntimeError):
    """The launcher cannot safely continue in this local checkout."""


def local_ports() -> tuple[int, int]:
    """Choose canonical unprivileged ports without probing or altering other processes."""
    def selected(name: str, default: int) -> int:
        raw = os.environ.get(name)
        if raw is None:
            return default
        if not re.fullmatch(r"[1-9][0-9]{3,4}", raw):
            raise LocalError(f"{name} must be a canonical local port between 1024 and 65535")
        value = int(raw)
        if not 1024 <= value <= 65535:
            raise LocalError(f"{name} must be an unprivileged local port")
        return value

    backend = selected("WAYLANE_LOCAL_DEV_BACKEND_PORT", 8321)
    frontend = selected("WAYLANE_LOCAL_DEV_FRONTEND_PORT", 5174)
    if backend == frontend:
        raise LocalError("Backend and Frontend local ports must be different")
    return backend, frontend


def private_bind_ip() -> str:
    """Select the IPv4 source routed towards Playwright (no datagram sent)."""
    for target in ("chromium", "192.0.2.1"):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
                probe.connect((target, 9222))
                address = probe.getsockname()[0]
            ip = ipaddress.ip_address(address)
            if ip.version == 4 and ip.is_private and not ip.is_loopback and not ip.is_link_local:
                return address
        except (OSError, ValueError):
            continue
    raise LocalError("No private IPv4 route for the isolated Playwright browser")


def ensure_state() -> None:
    """Refuse symlinks, maintain one private runtime without resetting data."""
    if STATE.parent.is_symlink() or STATE.is_symlink() or LOGS.is_symlink():
        raise LocalError("Symlinked local fixture state is not allowed")
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    LOGS.mkdir(exist_ok=True, mode=0o700)
    STATE.chmod(0o700)
    LOGS.chmod(0o700)


@contextmanager
def exclusive():
    ensure_state()
    lockfile = STATE / "launcher.lock"
    if lockfile.is_symlink():
        raise LocalError("Symlinked local lock file is not allowed")
    fd = os.open(lockfile, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)


def pid_path(name: str) -> Path:
    if name not in {"backend", "frontend"}:
        raise LocalError("Unknown local process")
    return STATE / (name + ".pid.json")


def process_ticks(pid: int) -> str | None:
    try:
        # /proc/<pid>/stat's starttime is field 22 (index 19 after comm).
        return Path(f"/proc/{pid}/stat").read_text().rsplit(") ", 1)[1].split()[19]
    except (OSError, IndexError, ValueError):
        return None


def owned_pid(name: str) -> int | None:
    path = pid_path(name)
    if path.is_symlink():
        raise LocalError(f"Refusing symlinked {name} PID record")
    if not path.exists():
        return None
    try:
        record = json.loads(path.read_text())
        pid, ticks = record["pid"], record["ticks"]
        if type(pid) is not int or pid <= 1 or type(ticks) is not str:
            raise ValueError("bad identity")
    except (OSError, ValueError, KeyError) as exc:
        raise LocalError(f"Invalid {name} PID record; do not overwrite it") from exc
    current_ticks = process_ticks(pid)
    if current_ticks is None:
        path.unlink()  # dead process, only our private PID metadata
        return None
    try:
        cwd = Path(os.readlink(f"/proc/{pid}/cwd"))
        group_is_own = os.getpgid(pid) == pid
        uid = Path(f"/proc/{pid}/status").read_text().split("Uid:\t", 1)[1].split()[0]
    except (OSError, IndexError) as exc:
        raise LocalError(f"Cannot verify existing {name} process ownership") from exc
    allowed = {ROOT, BACKEND} if name == "backend" else {ROOT, FRONTEND}
    if current_ticks != ticks or cwd not in allowed or not group_is_own or int(uid) != os.getuid():
        raise LocalError(f"{name} PID identity changed; refusing to control unrelated process")
    return pid


def port_in_use(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.25):
            return True
    except OSError:
        return False


def ci_bun_binary() -> str:
    """Use exactly the Bun version from the WayLane GitHub CI matrix."""
    candidates = (STATE / "toolchains/bun", shutil.which("bun"))
    for binary in candidates:
        if not binary or not os.access(binary, os.X_OK):
            continue
        try:
            version = subprocess.run(
                [str(binary), "--version"], capture_output=True, text=True,
                timeout=5, check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            continue
        if version.returncode == 0 and version.stdout.strip() == "1.4.4":
            return str(binary)
    raise LocalError("WayLane CI requires Bun 1.4.4; install it in PATH or .runtime/local-dev/toolchains/bun")


def prepared() -> None:
    """Use existing locked dependencies or install missing ones locally."""
    if not (ROOT / ".git").exists():
        raise LocalError("Run only inside the existing WayLane Git repository")
    if not (BACKEND / "app/db/models.py").is_file() or not (FRONTEND / "vite.config.mts").is_file():
        raise LocalError("The WayLane frontend/backend sources are missing")
    if not (BACKEND / "uv.lock").is_file() or not (FRONTEND / "bun.lock").is_file():
        raise LocalError("The WayLane dependency lockfiles are missing")
    ensure_state()
    bun = ci_bun_binary()
    if not (BACKEND / ".venv/bin/python").is_file() or not (BACKEND / ".venv/bin/uvicorn").is_file():
        uv = shutil.which("uv")
        if not uv:
            raise LocalError("uv required for the pinned Python 3.14 backend environment")
        print("Installing locked WayLane Backend dependencies locally", flush=True)
        try:
            subprocess.run([uv, "sync", "--frozen"], cwd=BACKEND,
                           env=environment("127.0.0.1"), check=True)
        except subprocess.CalledProcessError as exc:
            raise LocalError("Backend uv sync failed; no server started") from exc
    if not (FRONTEND / "node_modules/.bin/vite").exists():
        print("Installing locked WayLane Frontend dependencies locally", flush=True)
        try:
            subprocess.run([bun, "install", "--frozen-lockfile"], cwd=FRONTEND,
                           env=environment("127.0.0.1"), check=True)
        except subprocess.CalledProcessError as exc:
            raise LocalError("Frontend bun install failed; no server started") from exc
    if (not (BACKEND / ".venv/bin/python").is_file() or
            not (BACKEND / ".venv/bin/uvicorn").is_file() or
            not (FRONTEND / "node_modules/.bin/vite").exists()):
        raise LocalError("Locked local dependencies are incomplete; no server started")


def environment(host: str) -> dict[str, str]:
    # Deliberately do not inherit SQLAlchemy DSNs, production auth, cloud keys,
    # tokens or environment-specific gateway config from the caller.
    allowed = ("HOME", "PATH", "LANG", "LC_ALL", "TMPDIR", "TERM", "USER")
    base = {key: os.environ[key] for key in allowed if key in os.environ}
    base["WAYLANE_LOCAL_DEV_STATE"] = str(STATE)
    base["WAYLANE_LOCAL_DEV_HOST"] = host
    base["WAYLANE_LOCAL_DEV_BACKEND_PORT"] = str(BACKEND_PORT)
    base["WAYLANE_LOCAL_DEV_FRONTEND_PORT"] = str(FRONTEND_PORT)
    base["PYTHONDONTWRITEBYTECODE"] = "1"
    base["NODE_OPTIONS"] = "--max-old-space-size=2048"
    return base


def launch(name: str, host: str) -> int:
    script = ROOT / f"scripts/local-dev/start-{name}.sh"
    logfile = LOGS / (name + ".log")
    if logfile.is_symlink():
        raise LocalError(f"Refusing symlinked {name} log")
    fd = os.open(logfile, os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0), 0o600)
    env = environment(host)
    if name == "frontend":
        env["PATH"] = str(Path(ci_bun_binary()).parent) + os.pathsep + env.get("PATH", "")
    with os.fdopen(fd, "ab", buffering=0) as output:
        process = subprocess.Popen(
            ["bash", str(script)], cwd=ROOT, env=env,
            stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
            start_new_session=True, close_fds=True, umask=0o077,
        )
    ticks = process_ticks(process.pid)
    if ticks is None:
        raise LocalError(f"{name} exited before process identity was recorded")
    path = pid_path(name)
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
    with os.fdopen(fd, "w") as stream:
        json.dump({"pid": process.pid, "ticks": ticks}, stream)
        stream.write("\n")
    print(f"{name}: launched local process {process.pid}", flush=True)
    return process.pid


def http_status(url: str, *, timeout: float = 2) -> tuple[int, str] | None:
    try:
        with urlopen(url, timeout=timeout) as reply:
            return reply.status, reply.headers.get("Content-Type", "")
    except HTTPError as exc:
        return exc.code, exc.headers.get("Content-Type", "")
    except (URLError, OSError):
        return None


def require_http(name: str, url: str, expected: int, *, json_type: bool = False, timeout: float = 2) -> None:
    outcome = http_status(url, timeout=timeout)
    if outcome is None or outcome[0] != expected or (json_type and "json" not in outcome[1]):
        raise LocalError(f"{name} failed: expected HTTP {expected} at {url}, got {outcome}")


def wait_ready(name: str, url: str, *, deadline_seconds: int = 75) -> None:
    deadline = time.monotonic() + deadline_seconds
    while time.monotonic() < deadline:
        if owned_pid(name) is None:
            raise LocalError(f"{name} stopped during startup; inspect {LOGS / (name + '.log')}")
        outcome = http_status(url)
        if outcome and outcome[0] == 200:
            return
        time.sleep(0.7)
    raise LocalError(f"{name} not ready; inspect {LOGS / (name + '.log')}")


def stop_owned(name: str) -> None:
    pid = owned_pid(name)
    if pid is None:
        print(f"{name}: already stopped")
        return
    os.killpg(pid, signal.SIGTERM)
    for _ in range(25):
        if process_ticks(pid) is None:
            pid_path(name).unlink(missing_ok=True)
            print(f"{name}: stopped")
            return
        time.sleep(0.2)
    # Never SIGKILL unknown descendants or processes; report incomplete stop.
    raise LocalError(f"{name} did not terminate after SIGTERM; inspect its PID and logs")


def credentials() -> None:
    """Reveal only the isolated local admin login on explicit operator request."""
    db_path = STATE / "waylane-local.sqlite3"
    path = STATE / "owner-credentials.json"
    if path.is_symlink() or db_path.is_symlink() or not path.is_file() or not db_path.is_file():
        raise LocalError("Local environment not initialized; run `up` first")
    metadata = path.stat()
    if metadata.st_uid != os.getuid() or stat.S_IMODE(metadata.st_mode) != 0o600:
        raise LocalError("Local credential file ownership or mode is unsafe; refusing to display")
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise LocalError("Local credentials are unreadable; refusing to reset them") from exc
    if (not isinstance(payload, dict) or
            not isinstance(payload.get("username"), str) or not payload["username"] or
            not isinstance(payload.get("password"), str) or not payload["password"]):
        raise LocalError("Invalid local credential record; refusing to reset it")
    print(json.dumps({"username": payload["username"], "password": payload["password"]},
                     ensure_ascii=False))


def browser_url(host: str) -> str:
    return f"http://{host}:{FRONTEND_PORT}/#/"


def status(host: str) -> None:
    for name in ("backend", "frontend"):
        pid = owned_pid(name)
        print(f"{name}: {'running (pid ' + str(pid) + ')' if pid else 'stopped'}")
    print(f"Live Vite/HMR URL (Internal Playwright): {browser_url(host)}")
    print(f"Local development state: {STATE} (standalone backend, no external Core/Node)")
    print("Local login: waylane_local_admin; password: manage.py credentials (explicit read)")


def check_hmr_websocket(host: str) -> None:
    """Verify live Vite HMR WebSocket negotiation, not just its JS asset."""
    url = f"http://{host}:{FRONTEND_PORT}/@vite/client"
    try:
        with urlopen(url, timeout=3) as response:
            client = response.read(512_000).decode("utf-8", "replace")
        match = re.search(r'const wsToken = "([^"]+)"', client)
        if match is None:
            raise LocalError("Vite client did not advertise its HMR WebSocket token")
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        origin = f"{host}:{FRONTEND_PORT}"
        handshake = (
            f"GET /?token={match.group(1)} HTTP/1.1\r\n"
            f"Host: {origin}\r\n"
            "Upgrade: websocket\r\nConnection: Upgrade\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Protocol: vite-hmr\r\n"
            f"Origin: http://{origin}\r\n\r\n"
        )
        with socket.create_connection((host, FRONTEND_PORT), timeout=3) as sock:
            sock.sendall(handshake.encode("ascii"))
            first_line = sock.recv(512).split(b"\r\n", 1)[0]
        if b" 101 " not in first_line:
            raise LocalError("Vite HMR WebSocket upgrade was rejected")
    except (OSError, URLError) as exc:
        raise LocalError("Cannot negotiate the local Vite HMR WebSocket") from exc


def check(host: str) -> None:
    if owned_pid("backend") is None or owned_pid("frontend") is None:
        raise LocalError("Both local processes must be running; run up")
    backend = f"http://127.0.0.1:{BACKEND_PORT}"
    frontend = f"http://{host}:{FRONTEND_PORT}"
    require_http("FastAPI health", backend + "/health", 200)
    require_http("FastAPI OpenAPI", backend + "/openapi.json", 200, json_type=True, timeout=12)
    require_http("Authentication required for catalog", backend + "/api/core-configurations/blazecore", 401, json_type=True)
    require_http("Vite UI", frontend + "/", 200)
    require_http("Vite HMR client", frontend + "/@vite/client", 200)
    check_hmr_websocket(host)
    require_http("Vite API proxy (not SPA fallback)",
                 frontend + "/api/waylane-local-dev-missing-route", 404, json_type=True)
    database = STATE / "waylane-local.sqlite3"
    if database.is_symlink() or not database.exists():
        raise LocalError("Local development database missing or symlinked")
    with sqlite3.connect(f"file:{database}?mode=ro", uri=True) as db:
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        if not {"admins", "subscriptions", "core_configs", "blazecore_saved_configs", "node_agent_blazecore_profiles"} <= tables:
            raise LocalError("Local database does not match current WayLane tables")
        accounts = db.execute("SELECT username FROM admins").fetchall()
        if ("waylane_local_admin",) not in accounts:
            raise LocalError("Default local admin is missing from the SQLite database")
        columns = {row[1] for row in db.execute("PRAGMA table_info(node_agent_blazecore_profiles)")}
        if not {"source_config_id", "source_config_revision"} <= columns:
            raise LocalError("Local database lacks current BlazeCore assignment schema")
    print("READY: real FastAPI lifespan + OpenAPI; local API auth 401; Vite 200; HMR WebSocket 101; API proxy 404; SQLite schema")
    print(f"Playwright MCP URL: {browser_url(host)}")


def up(host: str) -> None:
    prepared()
    started: list[str] = []
    try:
        if owned_pid("backend") is None:
            if port_in_use("127.0.0.1", BACKEND_PORT):
                raise LocalError(f"Port {BACKEND_PORT} is owned by an unmanaged process; not replacing it")
            launch("backend", host)
            started.append("backend")
        wait_ready("backend", f"http://127.0.0.1:{BACKEND_PORT}/health")
        if owned_pid("frontend") is None:
            if port_in_use(host, FRONTEND_PORT) or port_in_use("127.0.0.1", FRONTEND_PORT):
                raise LocalError(f"Port {FRONTEND_PORT} is owned by an unmanaged process; not replacing it")
            launch("frontend", host)
            started.append("frontend")
        wait_ready("frontend", f"http://{host}:{FRONTEND_PORT}/")
        check(host)
    except BaseException:
        for name in reversed(started):
            try:
                stop_owned(name)
            except LocalError:
                pass
        raise


def main() -> None:
    global BACKEND_PORT, FRONTEND_PORT
    parser = argparse.ArgumentParser(description="Standalone WayLane local backend/frontend with live Vite HMR")
    parser.add_argument("action", choices=("setup", "up", "status", "check", "down", "credentials"))
    args = parser.parse_args()
    try:
        BACKEND_PORT, FRONTEND_PORT = local_ports()
        with exclusive():
            if args.action == "setup":
                prepared()
                print("WayLane local backend/frontend prerequisites ready")
            elif args.action == "credentials":
                credentials()
            elif args.action == "down":
                for name in ("frontend", "backend"):
                    stop_owned(name)
                print("Local SQLite/credentials preserved")
            else:
                host = private_bind_ip()
                if args.action == "up":
                    up(host)
                elif args.action == "check":
                    check(host)
                else:
                    status(host)
    except LocalError as exc:
        raise SystemExit("WayLane local-dev: " + str(exc)) from exc


if __name__ == "__main__":
    main()
