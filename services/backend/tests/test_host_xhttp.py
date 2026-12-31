"""Native XHTTP hosts must use the client settings of their own snapshot."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import insert, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.blazecore_xhttp.adapters import XHTTPPublication, encode_xhttp_publications
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.adapters.repository import create_empty_saved
from app.core_configs_catalog.domain import managed_xhttp_entry
from app.db.base import Base
from app.db.models import (
    blazecore_saved_configs as saved,
    node_agent_blazecore_desired as desired,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
)
from app.host_rendering.adapters.inbounds import _listeners, host_inbounds
from app.host_rendering.adapters.projection import project_subscription_inbound
from app.models.host import BaseHost
from app.subscription.adapters.renderers.xray import XrayConfiguration
from tests.database import isolated_engine


@pytest.fixture(autouse=True)
def vault(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())


def listener(name="web", port=32046):
    entry = managed_xhttp_entry(name, "127.0.0.1", port, "/" + name)
    entry["protocol"].update(uplinkHTTPMethod="GET", sessionIDKey="session", scMaxBufferedPosts=15)
    entry["protocol"]["protocol"]["decryption"] = "server-only-" + name
    return entry


def publication(name="web", encryption="client-web", enabled=True):
    return XHTTPPublication(
        name=name, public_host="origin.example", public_port=443, http_host="origin.example",
        tls_sni="origin.example", ingress_owner="test", client_encryption=encryption, enabled=enabled,
    )


def test_cdn_uses_its_own_address_and_listener_client_fields():
    ciphertext = encode_xhttp_publications([publication("other", "client-other"), publication()])
    data = _listeners([listener(), listener("other", 32047)], ciphertext)
    assert data["other"]["encryption"] == "client-other"
    assert "server-only" not in str(data) and "scMaxBufferedPosts" not in str(data)
    host = BaseHost(remark="CDN", address={"cdn.example"}, inbound_tag="web", priority=1, port=443)
    inbound = project_subscription_inbound(host, data["web"], None, False)
    inbound.port = 443
    outbound, _ = XrayConfiguration()._build_vless("cdn.example", inbound, {"id": uuid4()})
    peer, = outbound["settings"]["vnext"]
    assert peer["address"] == "cdn.example" and peer["users"][0]["encryption"] == "client-web"
    transport = outbound["streamSettings"]["xhttpSettings"]
    assert transport["path"] == "/web" and transport["mode"] == "packet-up"
    assert transport["extra"]["uplinkHTTPMethod"] == "GET"
    assert transport["extra"]["sessionIDKey"] == "session"


@pytest.mark.parametrize("bindings", [
    [], [publication(enabled=False)], [publication(encryption="none")],
    [publication(encryption="server-only-web")], [publication(), publication()],
])
def test_unusable_encryption_never_downgrades_or_hides_plain_listener(bindings):
    plain = managed_xhttp_entry("plain", "127.0.0.1", 32047, "/plain")
    data = _listeners([listener(), plain], encode_xhttp_publications(bindings))
    assert set(data) == {"plain"} and data["plain"]["encryption"] == "none"


@pytest.mark.asyncio
async def test_hosts_follow_profile_publication_revision_instead_of_newer_draft():
    engine = isolated_engine()
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            blob = encode_source([listener()])
            record = await create_empty_saved(db, "External", blob)
            await db.execute(update(saved).values(
                show_in_hosts=True, revision=4, encrypted_xhttp_publications=encode_xhttp_publications([publication()]),
            ))
            assert (await host_inbounds(db))["web"]["encryption"] == "client-web"
            node, now = str(uuid4()), datetime.now(UTC)
            await db.execute(insert(registrations).values(
                node_uuid=node, display_name=node, secret_hash="test", status="approved",
                agent_version="test", capabilities=[], created_at=now,
            ))
            await db.execute(insert(desired).values(node_uuid=node, action="deploy", generation=1, updated_at=now))
            await db.execute(insert(profiles).values(
                node_uuid=node, generation=1, revision=5, ports={}, source_config_id=record["id"],
                source_config_revision=3, updated_at=now, encrypted_native_config=blob,
                encrypted_xhttp_publications=encode_xhttp_publications([publication(encryption="assigned")]),
                xhttp_publications_revision=5,
            ))
            assert (await host_inbounds(db))["web"]["encryption"] == "assigned"
            await db.execute(update(profiles).values(xhttp_publications_revision=3))
            assert "web" not in await host_inbounds(db)
    finally:
        await engine.dispose()
