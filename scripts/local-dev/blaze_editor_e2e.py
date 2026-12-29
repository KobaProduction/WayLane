"""Isolated Windows/WSL smoke: real editor dialog -> FastAPI TLS -> Go WSS driver -> local Core.

Use existing offline toolchains:
  <backend-venv-python> scripts/local-dev/blaze_editor_e2e.py --go /absolute/path/to/go \
    --core /absolute/path/to/blazecore --sha256 <verified-digest>
Run in WSL with the checkout on the Windows drive. Requires installed node.exe
and Playwright dependencies in services/frontend. Does not install anything.
No full panel lifespan, production Agent/container, or image verification here.
"""
from __future__ import annotations

import argparse
from timescaledb import disposable_dsn
import asyncio
from datetime import UTC, datetime
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "services/frontend"
BACKEND = ROOT / "services/backend"
NODE = ROOT / "services/node"
TEST_NAME = "^TestBlazeEditorWorkspaceE2E$"


def reserve():
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    return sock


def require_tools(args):
    if not sys.platform.startswith("linux") or not Path("/proc/sys/fs/binfmt_misc").exists():
        raise SystemExit("Run this smoke in WSL with Windows node.exe available.")
    argv = (args.go, args.core)
    if not all(path.is_absolute() and path.is_file() and os.access(path, os.X_OK) for path in argv):
        raise SystemExit("Use absolute paths to existing Go and local BlazeCore executables.")
    if not re.fullmatch(r"[a-f0-9]{64}", args.sha256):
        raise SystemExit("The exact local BlazeCore SHA-256 is required.")
    with args.core.open("rb") as binary:
        if hashlib.file_digest(binary, "sha256").hexdigest() != args.sha256:
            raise SystemExit("Local BlazeCore SHA-256 does not match; nothing was started.")
    names = {name: shutil.which(name) for name in ("node.exe", "wslpath", "openssl", "unshare", "mount")}
    for name, tool in names.items():
        if not tool:
            raise SystemExit(f"Existing {name} is required; this smoke does not install it.")
    return names


async def wait_started(server, server_task):
    async with asyncio.timeout(12):
        while not server.started:
            if server_task.done():
                await server_task
                raise RuntimeError("The isolated FastAPI server failed to start.")
            await asyncio.sleep(0.05)


async def stop_process(proc, stop=None):
    if proc is None or proc.returncode is not None:
        return
    if stop is not None:
        stop.touch()
        try:
            await asyncio.wait_for(proc.wait(), 12)
            return
        except asyncio.TimeoutError:
            pass
    # The owned process starts a fresh process group; never target another
    # Node, browser, Core or service by executable name or by scanning PIDs.
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        await asyncio.wait_for(proc.wait(), 5)
    except asyncio.TimeoutError:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await proc.wait()


async def run(args, tools, state):
    # Read no local .env, inherit no backend, proxy or deployment configuration.
    home = str(Path.home())
    path = os.environ.get("PATH", os.defpath)
    interop = {key: os.environ[key] for key in ("WSL_INTEROP", "WSL_DISTRO_NAME") if key in os.environ}
    os.chdir(state)
    os.environ.clear()
    os.environ.update({
        **interop,
        "PATH": path,
        "HOME": home,
        "PYTHONUNBUFFERED": "1",
        "SQLALCHEMY_DATABASE_URL": disposable_dsn(),
        "SUDO_USERNAME": "waylane_editor_smoke",
        "SUDO_PASSWORD": secrets.token_urlsafe(32),
        "JWT_ACCESS_TOKEN_EXPIRE_MINUTES": "7",
        "NATS_ENABLED": "false",
        "OTEL_SDK_DISABLED": "true",
        "TESTING": "false",
        "GOPROXY": "off",
        "GOSUMDB": "off",
        "GOTOOLCHAIN": "local",
        "GOWORK": "off",
    })
    sys.path.insert(0, str(BACKEND))
    import uvicorn
    from cryptography.fernet import Fernet
    from fastapi import Depends, FastAPI
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import insert

    os.environ["WAYLANE_TLS_SECRET_KEY"] = Fernet.generate_key().decode()
    from app.db.base import Base, SessionLocal, engine
    from app.db.models import JWT, node_agent_blazecore_desired
    from app.blazecore_control.domain.release import BLAZE_STABLE_IMAGE, blaze_pilot_config
    from app.routers import node_control_ws, saved_core_configs
    from app.routers.authentication import get_current
    from app.routers.node_registry import create_classic_node
    from app.admin_access.adapters.session_tokens import create_admin_token

    cert = state / "loopback.crt"
    key = state / "loopback.key"
    subprocess.run([
        tools["openssl"], "req", "-x509", "-nodes", "-newkey", "rsa:2048",
        "-keyout", str(key), "-out", str(cert), "-days", "1",
        "-subj", "/CN=WayLane Local Editor Smoke",
        "-addext", "subjectAltName=IP:127.0.0.1",
    ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    win_script = subprocess.check_output(
        [tools["wslpath"], "-w", str(FRONTEND / "tests/blaze-local-runtime.mjs")], text=True,
    ).strip()
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.include_router(saved_core_configs.router)
    app.include_router(node_control_ws.router)

    with reserve() as server_socket, reserve() as a, reserve() as b:
        port = server_socket.getsockname()[1]
        ports = a.getsockname()[1], b.getsockname()[1]
        # Hold all three distinct ports until the DB is seeded.
        port_a, port_b = ports
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with SessionLocal() as db:
            db.add(JWT(secret_key=secrets.token_hex(32)))
            await db.commit()
            node = await create_classic_node(db=db, _=object())
            await db.execute(insert(node_agent_blazecore_desired).values(
                node_uuid=node["node_uuid"], generation=1, applied_generation=0,
                action="deploy", image=BLAZE_STABLE_IMAGE, config=blaze_pilot_config(BLAZE_STABLE_IMAGE),
                runtime_status="pending", updated_at=datetime.now(UTC),
            ))
            await db.commit()
        token = await create_admin_token(None, os.environ["SUDO_USERNAME"])
        seed_route = "/api/core-configurations/blazecore/new/editor-document"
        seed = {
            "expected_revision": 1,
            "name": "Local editor proof",
            "inbound_changes": [{
                "operation": "local_proxy_create",
                "name": "editor-fixture",
                "kind": "socks",
                "port": port_a,
                "username": "fixture",
                "password": secrets.token_urlsafe(16),
            }],
        }
        # Real candidate API/auth and a new modern row, through in-process ASGI.
        # The private database and all three reserved ports remain isolated.
        async with AsyncClient(transport=ASGITransport(app=app), base_url="https://127.0.0.1") as client:
            response = await client.post(seed_route, json=seed, headers={"Authorization": f"Bearer {token}"})
        if response.status_code != 201:
            raise RuntimeError(f"Local modern editor seed failed (HTTP {response.status_code}).")
        document = response.json()
        if document.get("editor_format") != "json-v1" or document.get("revision") != 2 or not document.get("id"):
            raise RuntimeError("Local seed did not create an identified revision-two JSON v1 document.")
        a.close()
        b.close()

        @app.get("/__waylane_e2e__/listeners")
        async def listeners(_=Depends(get_current)):
            def listening(local_port):
                try:
                    with socket.create_connection(("127.0.0.1", local_port), timeout=0.25):
                        return True
                except ConnectionRefusedError:
                    return False
            return [await asyncio.to_thread(listening, p) for p in ports]

        server = uvicorn.Server(uvicorn.Config(
            app, host="127.0.0.1", port=port, log_level="warning", access_log=False,
            proxy_headers=False, timeout_graceful_shutdown=5,
            ssl_certfile=str(cert), ssl_keyfile=str(key), lifespan="off",
        ))
        server_task = asyncio.create_task(server.serve(sockets=[server_socket]))
        go = browser = None
        stop = state / "stop-node"
        try:
            await wait_started(server, server_task)
            print("Isolated FastAPI/TLS is ready; starting Go WSS test adapter.", flush=True)
            go = await asyncio.create_subprocess_exec(
                tools["unshare"], "--user", "--map-root-user", "--mount", "--propagation", "private",
                "sh", "-ec",
                'mount -t tmpfs -o mode=0755,size=1m tmpfs /run && exec "$@"',
                "waylane-editor-e2e", str(args.go), "test", ".", "-run", TEST_NAME,
                "-v", "-count=1", "-timeout=220s",
                cwd=NODE, start_new_session=True,
                env={
                    **os.environ,
                    "WAYLANE_EDITOR_E2E_PANEL": f"https://127.0.0.1:{port}",
                    "WAYLANE_EDITOR_E2E_CA": str(cert),
                    "WAYLANE_EDITOR_E2E_NODE_UUID": node["node_uuid"],
                    "WAYLANE_EDITOR_E2E_NODE_TOKEN": node["node_token"],
                    "WAYLANE_EDITOR_E2E_STOP": str(stop),
                    "BLAZECORE_SWAP_TEST_BINARY": str(args.core),
                    "BLAZECORE_SWAP_TEST_SHA256": args.sha256,
                },
            )
            browser = await asyncio.create_subprocess_exec(
                tools["node.exe"], win_script, cwd=FRONTEND,
                stdin=asyncio.subprocess.PIPE, start_new_session=True,
            )
            data = {
                "backendPort": port, "ca": cert.read_text(encoding="ascii"),
                "configId": document["id"], "nodeId": node["node_uuid"], "token": token,
                "portB": port_b,
            }
            async with asyncio.timeout(200):
                # If an early Go failure occurs, do not report a misleading browser timeout.
                browser_wait = asyncio.create_task(browser.communicate(json.dumps(data).encode("utf-8")))
                go_wait = asyncio.create_task(go.wait())
                done, _ = await asyncio.wait({browser_wait, go_wait}, return_when=asyncio.FIRST_COMPLETED)
                if go_wait in done:
                    raise RuntimeError(f"Local Go adapter ended before browser acceptance (exit {go.returncode}).")
                if browser.returncode:
                    raise RuntimeError(f"Browser/editor acceptance failed (exit {browser.returncode}).")
                stop.touch()
                if await asyncio.wait_for(go_wait, 15) != 0:
                    raise RuntimeError(f"Local Go adapter exited unsuccessfully (exit {go.returncode}).")
                print(f"PASS: TLS/WSS + local Core {args.sha256}; no image release or production Node used.", flush=True)
        finally:
            await stop_process(browser)
            await stop_process(go, stop)
            server.should_exit = True
            try:
                await asyncio.wait_for(server_task, 8)
            finally:
                await engine.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--go", required=True, type=Path)
    parser.add_argument("--core", required=True, type=Path)
    parser.add_argument("--sha256", required=True)
    args = parser.parse_args()
    tools = require_tools(args)
    with tempfile.TemporaryDirectory(prefix="waylane-editor-e2e-") as directory:
        try:
            asyncio.run(run(args, tools, Path(directory)))
        finally:
            os.chdir(ROOT)


if __name__ == "__main__":
    main()
