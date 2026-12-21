"""Public inbound projections shared by saved and draft editor reads."""

from typing import NotRequired, TypedDict

from . import public_local_proxies, public_managed_xhttp
from .endpoints import endpoint_list
from .preset_targets import public_native_preset_targets, public_native_tls_listener_targets
from .quic import hysteria_summary
from .reality import public_reality_listeners
from .wireguard import PublicWireguardPeers, public_wg_listeners, public_wg_peers

_PEER_FIELDS = frozenset({"wg.peer_public_key", "wg.pre_shared_key"})


class WireguardPeerInventory(PublicWireguardPeers):
    revision: int


class InboundInventory(TypedDict):
    revision: int
    hysteria: list[dict]
    endpoints: list[dict]
    proxies: list[dict]
    xhttp: list[dict]
    udp_listeners: list[dict]
    wireguard: list[dict]
    wireguard_peers: list[WireguardPeerInventory]
    reality: list[dict]
    tls: list[dict]
    dependencies: NotRequired[dict]


def wireguard_peer_inventory(entries: list[dict], name: str, revision: int) -> WireguardPeerInventory:
    inventory = public_wg_peers(entries, name)
    targets = public_native_preset_targets(entries)
    slots = next((target["slots"] for target in targets
                  if target["kind"] == "listener" and target["name"] == name), [])
    for peer in inventory["peers"]:
        peer["preset_fields"] = sorted({slot["field"] for slot in slots
                                        if slot.get("peer_index") == peer["index"]
                                        and slot["field"] in _PEER_FIELDS})
    return {"revision": revision, **inventory}


def _udp_listeners(entries: list[dict]) -> list[dict]:
    listeners = []
    for entry in entries:
        if entry.get("transport") not in {"udp", "quic"}:
            continue
        port = str(entry.get("address", "")).rpartition(":")[2]
        if port.isdecimal() and len(port) <= 5:
            listeners.append({"name": entry["name"], "port": int(port)})
    return listeners


def inbound_inventory(entries: list[dict], revision: int) -> InboundInventory:
    """Render from one decoded source; each protocol owns its safe projection."""
    wireguard = public_wg_listeners(entries)
    return {
        "hysteria": hysteria_summary(entries),
        "endpoints": endpoint_list(entries),
        "revision": revision,
        "proxies": public_local_proxies(entries),
        "xhttp": public_managed_xhttp(entries),
        "udp_listeners": _udp_listeners(entries),
        "wireguard": wireguard,
        "wireguard_peers": [
            wireguard_peer_inventory(entries, listener["name"], revision) for listener in wireguard
        ],
        "reality": public_reality_listeners(entries),
        "tls": public_native_tls_listener_targets(entries),
    }
