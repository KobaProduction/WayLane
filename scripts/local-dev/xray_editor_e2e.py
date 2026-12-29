"""Opt-in WSL editor acceptance with official Xray 26.10.21, using no real Docker or service.

Run: <backend venv>/bin/python scripts/local-dev/xray_editor_e2e.py --core /absolute/xray --go /absolute/go
Uses the existing frontend Playwright install on Windows and Go module/build caches in WSL.
A disposable user+network+mount+PID namespace has only loopback; the Go client connects
via authenticated TLS/Protobuf over a local Unix socket to an ephemeral TimescaleDB Panel.
"""

import argparse
from timescaledb import disposable_dsn
import asyncio
import hashlib
import json
import os
import secrets
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path

from blaze_editor_e2e import (
    BACKEND,
    FRONTEND,
    NODE,
    ROOT,
    reserve,
    stop_process,
    wait_started,
)

SHA = "a27e3f95ab6ce270956d0cecd32eda4686a811afc71c64a6a734a3dede14883e"
VERSION = "26.10.21"


def profile(port, origin):
    return {
        "log": {"loglevel": "warning"},
        "inbounds": [
            {"tag": "fixture-local", "listen": "127.0.0.1", "port": port, "protocol": "http", "settings": {}},
        ],
        "outbounds": [
            {"tag": "blocked", "protocol": "blackhole"},
            {
                "tag": "only-origin",
                "protocol": "freedom",
                "settings": {
                    "finalRules": [
                        {"action": "allow", "network": "tcp", "ip": ["127.0.0.1/32"], "port": str(origin)}
                    ],
                },
            },
        ],
        "routing": {
            "rules": [
                {"type": "field", "ip": ["127.0.0.1/32"], "port": str(origin), "outboundTag": "only-origin"},
            ]
        },
    }


async def exercise(args, base):
    if not args.go.is_absolute() or not args.core.is_absolute():
        raise ValueError("absolute verified binary paths required")
    with args.core.open("rb") as core_file:
        if hashlib.file_digest(core_file, "sha256").hexdigest() != SHA:
            raise ValueError("only the verified Linux release is accepted")
    node = shutil.which("node.exe")
    if not node:
        raise RuntimeError("installed Windows Node and frontend Playwright required")
    keep = {k: os.environ[k] for k in ("PATH", "HOME", "WSL_DISTRO_NAME", "WSL_INTEROP") if k in os.environ}
    os.chdir(base)
    os.environ.clear()
    os.environ.update(
        keep,
        SQLALCHEMY_DATABASE_URL=disposable_dsn(),
        SUDO_USERNAME="local_editor_smoke",
        SUDO_PASSWORD=secrets.token_urlsafe(32),
        JWT_ACCESS_TOKEN_EXPIRE_MINUTES="8",
        NATS_ENABLED="false",
        OTEL_SDK_DISABLED="true",
        TESTING="false",
        GOPROXY="off",
        GOSUMDB="off",
        GOTOOLCHAIN="local",
        GOWORK="off",
    )
    sys.path.insert(0, str(BACKEND))
    import uvicorn
    from cryptography.fernet import Fernet

    os.environ["WAYLANE_TLS_SECRET_KEY"] = Fernet.generate_key().decode()
    from app.db import editor_history
    from app.db.base import Base, SessionLocal, engine
    from app.db.models import (
        JWT,
        CoreConfig,
        CoreType,
        Settings,
        node_agent_xray_desired,
    )
    from app.routers import admin, core, node_control_ws, node_registry
    from app.routers.authentication import get_current
    from app.admin_access.adapters.session_tokens import create_admin_token
    from fastapi import Depends, FastAPI, HTTPException
    from sqlalchemy import insert

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    for router in (admin.router, core.router, node_control_ws.router, node_registry.node_registry_router):
        app.include_router(router)

    fixture_identity = Depends(get_current)

    @app.get("/__fixture__/traffic/{generation}")
    async def evidence(generation: int, _=fixture_identity):
        if generation not in (1, 2):
            raise HTTPException(404)
        path = base / f"traffic-{generation}.json"
        return json.loads(path.read_text()) if path.exists() else {"generation": 0}

    cert = base / "ca.pem"
    key = base / "ca.key"
    await asyncio.to_thread(
        subprocess.run,
        [
            "openssl",
            "req",
            "-x509",
            "-nodes",
            "-newkey",
            "rsa:2048",
            "-keyout",
            str(key),
            "-out",
            str(cert),
            "-days",
            "1",
            "-subj",
            "/CN=Local WayLane Xray QA",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    # These are private-net ports. They are never published to the host.
    pa, pb, origin = 31441, 31442, 31443
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with SessionLocal() as db:
        db.add(JWT(secret_key=secrets.token_hex(32)))
        db.add(
            Settings(
                webhook={},
                notification_enable={"core": {"modify": False}},
                subscription={},
                hwid={},
                general={},
            )
        )
        record = CoreConfig(name="Local configuration A", type=CoreType.xray, config=profile(pa, origin))
        record.revision = 2
        db.add(record)
        await db.flush()
        saved_id = record.id
        await editor_history.remember(
            db,
            saved_id,
            1,
            {
                "name": "Local configuration B",
                "config": profile(pb, origin),
                "exclude_inbound_tags": ["fixture-local"],
                "fallbacks_inbound_tags": [],
            },
        )
        enrollment = await node_registry.create_classic_node(db=db, _=object())
        await db.execute(
            insert(node_agent_xray_desired).values(
                node_uuid=enrollment["node_uuid"],
                generation=1,
                applied_generation=0,
                action="deploy",
                image_version=VERSION,
                config=profile(pa, origin),
                source_core_id=saved_id,
                region="fixture",
                runtime_status="pending",
                updated_at=datetime.now(UTC),
            )
        )
        await db.commit()
    token = await create_admin_token(None, os.environ["SUDO_USERNAME"])
    shim = base / "bin"
    shim.mkdir(mode=0o700)
    cli = shim / "docker"
    cli.write_text(
        "#!/bin/sh\nexec /usr/bin/python3 "
        + shlex.quote(str(ROOT / "scripts/local-dev/xray_editor_native_transport.py"))
        + ' "$@"\n'
    )
    cli.chmod(0o700)
    binary = base / "node.test"
    await asyncio.to_thread(
        subprocess.run, [args.go, "test", "-c", "-o", str(binary), "."], cwd=NODE, check=True
    )
    test_env = dict(
        os.environ,
        PATH=str(shim) + ":" + os.environ["PATH"],
        WL_XRAY_FIXTURE_DIR=str(base),
        WL_XRAY_FIXTURE_BINARY=str(args.core),
        WL_XRAY_PORT_A=str(pa),
        WL_XRAY_PORT_B=str(pb),
        WL_XRAY_ORIGIN_PORT=str(origin),
        WL_XRAY_NONCE=secrets.token_hex(24),
        WL_XRAY_NODE=enrollment["node_uuid"],
        WL_XRAY_TOKEN=enrollment["node_token"],
    )
    with reserve() as tcp, socket.socket(socket.AF_UNIX) as unix:
        unix.bind(str(base / "panel.sock"))
        port = tcp.getsockname()[1]
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                host="127.0.0.1",
                port=port,
                proxy_headers=False,
                access_log=False,
                log_level="warning",
                lifespan="off",
                ssl_certfile=str(cert),
                ssl_keyfile=str(key),
                timeout_graceful_shutdown=3,
            )
        )
        srv = asyncio.create_task(server.serve(sockets=[tcp, unix]))
        go = browser = None
        try:
            await wait_started(server, srv)
            go = await asyncio.create_subprocess_exec(
                "unshare",
                "--user",
                "--map-root-user",
                "--mount",
                "--propagation",
                "private",
                "--net",
                "--pid",
                "--fork",
                "--mount-proc",
                "--kill-child",
                "sh",
                "-ec",
                'mount -t tmpfs -o mode=0755,size=1m tmpfs /run; ip link set lo up; exec "$@"',
                "fixture",
                str(binary),
                "-test.run=^TestXrayEditorNativeReceipt$",
                "-test.v",
                "-test.timeout=195s",
                cwd=base,
                env=test_env,
                start_new_session=True,
            )
            script = (
                await asyncio.to_thread(
                    subprocess.check_output,
                    ["wslpath", "-w", str(FRONTEND / "tests/xray-local-runtime.mjs")],
                    text=True,
                )
            ).strip()
            browser = await asyncio.create_subprocess_exec(
                node, script, cwd=FRONTEND, stdin=asyncio.subprocess.PIPE, start_new_session=True
            )
            stdin = {
                "backendPort": port,
                "ca": cert.read_text(),
                "token": token,
                "core": saved_id,
                "node": enrollment["node_uuid"],
                "pa": pa,
                "pb": pb,
            }
            async with asyncio.timeout(185):
                bw = asyncio.create_task(browser.communicate(json.dumps(stdin).encode()))
                gw = asyncio.create_task(go.wait())
                done, _ = await asyncio.wait({bw, gw}, return_when=asyncio.FIRST_COMPLETED)
                if gw in done:
                    raise RuntimeError(f"Node exited early: {gw.result()}")
                if browser.returncode:
                    raise RuntimeError(f"Browser failed: {browser.returncode}")
                (base / "stop").touch()
                if await asyncio.wait_for(gw, 10):
                    raise RuntimeError("Node stop failed")
                print(
                    f"PASS: Xray {VERSION}, {SHA}, rev 2→3, generation 1→2; real private traffic.", flush=True
                )
        finally:
            await stop_process(browser)
            await stop_process(go)
            server.should_exit = True
            try:
                await asyncio.wait_for(srv, 8)
            finally:
                await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--go", type=Path, required=True)
    parser.add_argument("--core", type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="wlxe-", dir="/tmp") as name:
        try:
            asyncio.run(exercise(args, Path(name)))
        finally:
            os.chdir(ROOT)
