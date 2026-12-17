"""Disposable PostgreSQL contract tests for normal TLS publication and reference locks."""

import asyncio
from contextlib import suppress
from datetime import UTC, datetime

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import insert, select, text

from app.acme_issuance.adapters import SqlAcmePublisher
from app.acme_issuance.domain import IssuedCertificate
from app.db.acme import acme_dns_accounts, acme_orders
from app.db.base import Base
from app.db.tls import tls_presets
from app.routers.node_xray_resources_http import SQLCertificateBindings
from app.tls_preset_management.adapters import SqlPresetStore
from app.tls_preset_management.domain import ProtectedCertificate

pytestmark = [pytest.mark.postgres, pytest.mark.asyncio]
NOW = datetime(2030, 1, 1, tzinfo=UTC)
PRESET = "fixture"
CERTIFICATE = ProtectedCertificate("synthetic-public", "synthetic-encrypted", "digest", "CN=fake", NOW)


async def create_tables(engine):
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: Base.metadata.create_all(sync_conn, tables=[tls_presets, acme_dns_accounts, acme_orders])
        )


async def wait_for_lock(observer, waiting_pid: int, blocker_pid: int) -> None:
    async with asyncio.timeout(5):
        while blocker_pid not in (await observer.scalar(
            text("SELECT pg_blocking_pids(:waiting)"), {"waiting": waiting_pid},
        ) or []):
            await asyncio.sleep(0.025)


async def test_certificate_update_and_reference_key_share_are_compatible(postgres_engine, postgres_sessions):
    await create_tables(postgres_engine)
    async with postgres_sessions() as writer, postgres_sessions() as binding:
        store = SqlPresetStore(writer)
        await store.create_unique(PRESET, "local fixture", CERTIFICATE)
        assert await SQLCertificateBindings(binding).has_preset(PRESET)

        async with asyncio.timeout(5):
            assert await store.replace_certificate(PRESET, 1, CERTIFICATE, NOW)
            await store.commit()
        assert await writer.scalar(select(tls_presets.c.revision)) == 2
        await binding.rollback()


async def test_tls_delete_waits_for_acme_order_and_preserves_set_null(
    postgres_engine, postgres_sessions, monkeypatch,
):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    await create_tables(postgres_engine)
    async with postgres_sessions() as writer, postgres_sessions() as deleting, postgres_sessions() as observer:
        await SqlPresetStore(writer).create_unique(PRESET, "local fixture", CERTIFICATE)
        await writer.execute(insert(acme_dns_accounts).values(
            id="account", name="local fixture", provider="synthetic", encrypted_dns_token="not-used",
        ))
        await writer.execute(insert(acme_orders).values(
            id="order", name="local order", preset_id=PRESET, dns_account_id="account",
            email="fixture@example.invalid", domains=["fixture.example.invalid"], status="ready",
        ))
        await writer.commit()

        publisher = SqlAcmePublisher(writer)
        assert (await publisher.lock_order("order")).preset_id == PRESET
        writer_pid = await writer.scalar(text("SELECT pg_backend_pid()"))
        delete_pid = await deleting.scalar(text("SELECT pg_backend_pid()"))
        store = SqlPresetStore(deleting)

        async def delete_preset():
            assert await store.lock_for_delete(PRESET)
            await store.delete(PRESET)
            await store.commit()

        pending = asyncio.create_task(delete_preset())
        try:
            await wait_for_lock(observer, delete_pid, writer_pid)
            renewal = IssuedCertificate(
                "renewed-public", "ephemeral", "ignored", "new", "CN=fake", NOW,
            )
            async with asyncio.timeout(5):
                await publisher.rotate_preset(PRESET, 2, NOW, renewal)
                await publisher.commit()
                await pending
        finally:
            if not pending.done():
                pending.cancel()
                with suppress(asyncio.CancelledError):
                    await pending

        remaining = (await observer.execute(select(acme_orders.c.id, acme_orders.c.preset_id))).one()
        assert (remaining.id, remaining.preset_id) == ("order", None)
        assert await observer.scalar(select(tls_presets.c.id)) is None
