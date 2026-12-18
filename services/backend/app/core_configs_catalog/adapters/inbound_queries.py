"""Read-only saved listener queries; native sources stay inside this adapter."""

from collections.abc import Callable
from typing import TypedDict

from sqlalchemy.ext.asyncio import AsyncSession

from app.blazecore_native_gate.adapters.document import decode_native_entries
from app.blazecore_xhttp.adapters import decode_xhttp_publications
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.adapters.document import modern_entries
from app.core_configs_catalog.domain import (
    SavedConfigurationError,
    dependency_index,
    public_local_proxies,
    public_managed_xhttp,
)
from app.core_configs_catalog.domain.inbounds import (
    InboundInventory,
    WireguardPeerInventory,
    inbound_inventory,
    wireguard_peer_inventory,
)
from app.core_configs_catalog.domain.preset_targets import public_native_tls_listener_targets
from app.core_configs_catalog.domain.reality import public_reality_listeners
from app.core_configs_catalog.domain.wireguard import public_wg_listeners

_MISSING_LISTENER = "Saved BlazeCore configuration was not found"
_MISSING_MODERN = "Saved BlazeCore configuration does not exist"


class ListenerList(TypedDict):
    id: str
    name: str
    revision: int
    items: list[dict]


class TlsTargetList(TypedDict):
    revision: int
    items: list[dict]


async def _saved_row(db: AsyncSession, config_id: str, missing: str) -> dict:
    row = await repository.saved_row(db, config_id)
    if row is None:
        raise SavedConfigurationError(missing)
    return row


async def _listener_list(
    db: AsyncSession, config_id: str, render: Callable[[list[dict]], list[dict]],
    decode: Callable[[str | None], list[dict]],
) -> ListenerList:
    row = await _saved_row(db, config_id, _MISSING_LISTENER)
    return {"id": row["id"], "name": row["name"], "revision": row["revision"],
            "items": render(decode(row["encrypted_native_config"]))}


async def list_local_proxy_editor(db: AsyncSession, config_id: str) -> ListenerList:
    return await _listener_list(db, config_id, public_local_proxies, decode_native_entries)


async def list_managed_xhttp_editor(db: AsyncSession, config_id: str) -> ListenerList:
    return await _listener_list(db, config_id, public_managed_xhttp, decode_native_entries)


async def list_saved_wireguard_editor(db: AsyncSession, config_id: str) -> ListenerList:
    return await _listener_list(db, config_id, public_wg_listeners, modern_entries)


async def list_saved_reality_editor(db: AsyncSession, config_id: str) -> ListenerList:
    return await _listener_list(db, config_id, public_reality_listeners, modern_entries)


async def list_saved_native_inbound_editor(db: AsyncSession, config_id: str) -> InboundInventory:
    row = await _saved_row(db, config_id, _MISSING_MODERN)
    entries = modern_entries(row["encrypted_native_config"])
    snapshot = inbound_inventory(entries, row["revision"])
    dependencies = dependency_index(entries, await repository.list_preset_bindings(db, config_id),
                                    decode_xhttp_publications(row["encrypted_xhttp_publications"]))
    if dependencies:
        snapshot["dependencies"] = dependencies
    return snapshot


async def list_saved_tls_listener_targets(db: AsyncSession, config_id: str) -> TlsTargetList:
    row = await _saved_row(db, config_id, _MISSING_MODERN)
    entries = modern_entries(row["encrypted_native_config"])
    return {"revision": row["revision"], "items": public_native_tls_listener_targets(entries)}


async def list_saved_wireguard_peers(db: AsyncSession, config_id: str, name: str) -> WireguardPeerInventory:
    row = await _saved_row(db, config_id, _MISSING_MODERN)
    return wireguard_peer_inventory(modern_entries(row["encrypted_native_config"]), name, row["revision"])
