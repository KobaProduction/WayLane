from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.notification_delivery.adapters import dedup as notification_dedup
from app.notification_delivery.adapters.events import connect_node, recovered_node


@pytest.fixture(autouse=True)
def _reset_notification_dedup(monkeypatch: pytest.MonkeyPatch):
    notification_dedup._local_claims.clear()
    notification_dedup._kv = None
    monkeypatch.setattr(notification_dedup.server_settings, "workers", 4)
    monkeypatch.setattr(notification_dedup, "is_nats_enabled", lambda: False)
    yield
    notification_dedup._local_claims.clear()


@pytest.mark.asyncio
async def test_single_worker_does_not_dedup(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(notification_dedup.server_settings, "workers", 1)
    monkeypatch.setattr(notification_dedup, "_claim_shared", AsyncMock(side_effect=AssertionError("dedup must not run")))
    node = SimpleNamespace(id=3, name="Hetz Tunnel", node_version="0.5.4", xray_version="26.3.27")
    assert await notification_dedup.claim_notification_slot("connect_node", (node,), {}) is True
    assert await notification_dedup.claim_notification_slot("connect_node", (node,), {}) is True


@pytest.mark.asyncio
async def test_claim_notification_slot_drops_same_event_twice():
    node = SimpleNamespace(id=3, name="Hetz Tunnel", node_version="0.5.4", xray_version="26.3.27")
    assert await notification_dedup.claim_notification_slot("connect_node", (node,), {}) is True
    assert await notification_dedup.claim_notification_slot("connect_node", (node,), {}) is False


@pytest.mark.asyncio
async def test_safe_notification_wrapper_emits_once(monkeypatch: pytest.MonkeyPatch):
    gathered: list[str] = []

    async def record_panel_event(event):
        gathered.append(event.action)

    async def _enabled():
        class _Node:
            connect = True
            recovered = True

        class _Settings:
            node = _Node()

        return _Settings()

    monkeypatch.setattr("app.notification_delivery.adapters.events.notification_enable", _enabled)
    monkeypatch.setattr("app.notification_delivery.adapters.events.wh.notify", record_panel_event)

    node = SimpleNamespace(id=3, name="Hetz Tunnel", node_version="0.5.4", xray_version="26.3.27")
    await connect_node(node)
    await connect_node(node)
    await recovered_node(node)

    assert gathered == ["node.connect", "node.recovered"]


@pytest.mark.asyncio
async def test_claim_notification_slot_uses_shared_store_across_workers(monkeypatch: pytest.MonkeyPatch):
    notification_dedup._local_claims.clear()
    monkeypatch.setattr(notification_dedup, "is_nats_enabled", lambda: True)
    monkeypatch.setattr(notification_dedup, "_claim_shared", AsyncMock(return_value=False))

    node = SimpleNamespace(id=3, name="Hetz Tunnel", node_version="0.5.4", xray_version="26.3.27")
    assert await notification_dedup.claim_notification_slot("connect_node", (node,), {}) is False


def test_fingerprint_is_stable_for_same_node_event():
    node = SimpleNamespace(id=3, name="Hetz Tunnel", node_version="0.5.4", xray_version="26.3.27")
    other = SimpleNamespace(id=3, name="Hetz Tunnel", node_version="0.5.4", xray_version="26.3.27")
    assert notification_dedup.notification_fingerprint("connect_node", (node,), {}) == (
        notification_dedup.notification_fingerprint("connect_node", (other,), {})
    )
    assert notification_dedup.notification_fingerprint("connect_node", (node,), {}) != (
        notification_dedup.notification_fingerprint("error_node", (node,), {})
    )
