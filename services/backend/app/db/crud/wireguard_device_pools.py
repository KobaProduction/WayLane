"""Combine native and Xray address inventories without expanding routed prefixes."""

from ipaddress import ip_network

from app.core_wireguard_deployment.domain import interface_networks


def shared_pool_entries(interfaces):
    pools = {}
    for cfg in interfaces:
        for network in interface_networks(cfg["address"]):
            pools.setdefault(str(network), []).append((cfg, network))
    return pools


def unmanaged_offsets(cfg, network):
    reserved = set()
    for value in cfg.get("static", []):
        peer = ip_network(value, strict=False)
        if not peer.overlaps(network):
            continue
        if peer.num_addresses != 1:
            # A routed site-to-site prefix cannot be used as an automatic host pool.
            raise ValueError("WireGuard device pool intersects a routed peer range")
        reserved.add(int(peer.network_address) - int(network.network_address))
    return reserved
