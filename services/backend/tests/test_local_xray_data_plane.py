"""Opt-in local data-plane acceptance using a real Xray binary and WSS payloads.

No Docker, real customer identity, external listener or external traffic.
The Agent/Node transport endpoint is represented by AgentBinarySession; Xray
itself and the loopback HTTP request are real. Supply a verified local release
with WAYLANE_QA_XRAY_BINARY to execute this test.
"""

import asyncio
import json
import os
import socket
import subprocess
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from google.protobuf.json_format import MessageToDict
from sqlalchemy import update

from app.db.models import Subscription
from app.node_binary_transport import adapters as control
from app.node_subscription_sync.adapters import enqueue_managed_subscription_changes
from app.routers.node_registry import ManagedInboundInput, enable_managed_xray_inbound
from tests import test_node_managed_subscription_wss as fixtures


def _free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _normalize(value):
    # Protobuf Struct stores numbers as doubles. Go's JSON encoder emits
    # integral values as JSON integers; mirror that here for the real engine.
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, list):
        return [_normalize(item) for item in value]
    if isinstance(value, dict):
        return {key: _normalize(item) for key, item in value.items()}
    return value


@contextmanager
def _running_xray(binary, config, port, directory, name):
    config_file = directory / f"{name}.json"
    config_file.write_text(json.dumps(config), encoding="utf-8")
    config_file.chmod(0o600)
    with (directory / f"{name}.log").open("wb") as log:
        proc = subprocess.Popen(
            [str(binary), "run", "-config", str(config_file)],
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    pytest.fail(f"{name} exited before readiness (code {proc.returncode})")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                        break
                except OSError:
                    time.sleep(0.1)
            else:
                pytest.fail(f"{name} did not become ready")
            yield
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)


def test_local_xray_admission_and_revocation(tmp_path, monkeypatch):
    raw = os.getenv("WAYLANE_QA_XRAY_BINARY")
    if not raw:
        pytest.skip("Optional real loopback Xray acceptance requires a verified local binary")
    binary = Path(raw).resolve()
    assert binary.is_file() and os.access(binary, os.X_OK)
    vpn_port, socks_port = _free_port(), _free_port()
    assert vpn_port != socks_port

    # All listeners and allowed destinations are loopback-only.
    def local_config(tag="allow-vless", protocol="vless"):
        return {
            "log": {"loglevel": "warning"},
            "inbounds": [
                {
                    "tag": tag,
                    "listen": "127.0.0.1",
                    "port": vpn_port,
                    "protocol": protocol,
                    "settings": {"clients": [], "decryption": "none"},
                    "streamSettings": {"network": "tcp", "security": "none"},
                }
            ],
            "outbounds": [
                {"tag": "blocked", "protocol": "blackhole"},
                # The engine's default safety policy blocks loopback on VLESS.
                # Explicitly allow ONLY this ephemeral local test origin.
                {
                    "tag": "direct",
                    "protocol": "freedom",
                    "settings": {
                        "finalRules": [
                            {
                                "action": "allow",
                                "network": "tcp",
                                "ip": ["127.0.0.1/32"],
                                "port": str(origin.server_port),
                            }
                        ]
                    },
                },
            ],
            "routing": {
                "rules": [
                    {"type": "field", "ip": ["127.0.0.1/32"], "port": str(origin.server_port), "outboundTag": "direct"},
                ]
            },
        }

    monkeypatch.setattr(fixtures, "config", local_config)
    received = []

    class Origin(BaseHTTPRequestHandler):
        def do_GET(self):
            received.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"waylane-local-loopback-acceptance")

        def log_message(self, *_args):
            pass

    origin = ThreadingHTTPServer(("127.0.0.1", 0), Origin)
    thread = threading.Thread(target=origin.serve_forever, daemon=True)
    thread.start()
    target = f"http://127.0.0.1:{origin.server_port}/qa"

    def request():
        return subprocess.run(
            [
                "curl",
                "--silent",
                "--show-error",
                "--fail",
                "--max-time",
                "5",
                "--noproxy",
                "",
                "--socks5-hostname",
                f"127.0.0.1:{socks_port}",
                target,
            ],
            capture_output=True,
            timeout=8,
            check=False,
        )

    async def run():
        engine, factory, agent, node_uuid, paid_uuid, unpaid_uuid = await fixtures.setup_db(tmp_path)
        monkeypatch.setattr(control, "SessionLocal", factory)
        session = None
        try:
            async with factory() as db:
                await db.execute(
                    update(Subscription)
                    .where(Subscription.uuid == paid_uuid)
                    .values(entitlement_revision=1, policy_revision=1)
                )
                await db.commit()
                await enable_managed_xray_inbound(
                    node_uuid, "allow-vless", ManagedInboundInput(expected_generation=1), db=db, _=object()
                )
            session = control.AgentBinarySession(str(node_uuid), agent["node_token"])
            await session.receive(control.new_message("hello", str(node_uuid)))
            assert (await session.outgoing.get()).kind == "hello_ack"
            await session.push_desired()
            desired = await session.outgoing.get()
            assert desired.kind == "desired" and desired.generation == 2
            config = _normalize(MessageToDict(desired.payload, preserving_proto_field_name=True)["config"])
            clients = config["inbounds"][0]["settings"]["clients"]
            assert len(clients) == 1
            assert clients[0]["email"] == str(paid_uuid)
            assert all(item["email"] != str(unpaid_uuid) for item in clients)
            client = {
                "log": {"loglevel": "warning"},
                "inbounds": [
                    {
                        "listen": "127.0.0.1",
                        "port": socks_port,
                        "protocol": "socks",
                        "settings": {"auth": "noauth", "udp": False},
                    }
                ],
                "outbounds": [
                    {
                        "protocol": "vless",
                        "settings": {
                            "vnext": [
                                {
                                    "address": "127.0.0.1",
                                    "port": vpn_port,
                                    "users": [{"id": clients[0]["id"], "encryption": "none"}],
                                }
                            ]
                        },
                        "streamSettings": {"network": "tcp", "security": "none"},
                    }
                ],
            }
            with TemporaryDirectory(prefix="waylane-xray-loopback-") as work:
                directory = Path(work)
                with _running_xray(binary, config, vpn_port, directory, "server-allow"):
                    with _running_xray(binary, client, socks_port, directory, "client-allow"):
                        response = await asyncio.to_thread(request)
                        assert response.returncode == 0, f"Loopback Xray request failed (curl {response.returncode})"
                        assert response.stdout == b"waylane-local-loopback-acceptance"
                        assert received == ["/qa"]
                    await session.receive(
                        control.new_message(
                            "result", str(node_uuid), generation=2, core_id=control.CORE_ID, status="running"
                        )
                    )
                    assert (await session.outgoing.get()).status == "accepted"

                async with factory() as db:
                    await db.execute(
                        update(Subscription)
                        .where(Subscription.uuid == paid_uuid)
                        .values(entitlement="suspended", entitlement_revision=2)
                    )
                    await db.commit()
                    assert await enqueue_managed_subscription_changes(db) == 1
                await session.push_desired()
                revoked = await session.outgoing.get()
                assert revoked.kind == "desired" and revoked.generation == 3
                denied_config = _normalize(MessageToDict(revoked.payload, preserving_proto_field_name=True)["config"])
                assert denied_config["inbounds"][0]["settings"]["clients"] == []
                with _running_xray(binary, denied_config, vpn_port, directory, "server-deny"):
                    with _running_xray(binary, client, socks_port, directory, "client-deny"):
                        response = await asyncio.to_thread(request)
                        assert response.returncode != 0
                        assert received == ["/qa"], "Revoked credentials must not reach the HTTP origin"
                    await session.receive(
                        control.new_message(
                            "result", str(node_uuid), generation=3, core_id=control.CORE_ID, status="running"
                        )
                    )
                    assert (await session.outgoing.get()).status == "accepted"
        finally:
            if session:
                await session.close()
            await engine.dispose()

    try:
        asyncio.run(run())
    finally:
        origin.shutdown()
        origin.server_close()
        thread.join(timeout=5)
