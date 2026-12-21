from ipaddress import ip_network

import pytest

from app.core_wireguard_deployment.domain import WireGuardPoolUsage, peer_host_offset, project_pool_usage


def test_device_host_must_match_pool_family_and_exclude_reserved_and_routed_addresses():
    network = ip_network("::/120")
    reserved = frozenset({1})
    routes = (ip_network("::80/126"),)
    assert peer_host_offset(network, reserved, "::2/128", routes) == 2
    for invalid in ("0.0.0.2/32", "::1/128", "::81/128", "::2/120", "::ff/128", "::100/128"):
        assert peer_host_offset(network, reserved, invalid, routes) is None


def test_ipv4_wireguard_preview_sorts_recycled_first_and_preserves_cap():
    network = ip_network("10.77.0.0/29")
    reserved = frozenset({0, 1, 7, 9})
    recycle = [3, 0, 1, 2, 7, 9]

    assert project_pool_usage(network, reserved, 5, recycle, free_limit=10) == WireGuardPoolUsage(
        5, 1, 4, ["10.77.0.2", "10.77.0.3", "10.77.0.5", "10.77.0.6"]
    )
    assert project_pool_usage(network, reserved, 5, recycle, free_limit=1) == WireGuardPoolUsage(
        5, 1, 4, ["10.77.0.2"]
    )
    assert project_pool_usage(network, reserved, 5, recycle, free_limit=0) == WireGuardPoolUsage(5, 1, 4, [])


def test_ipv6_wireguard_preview_keeps_address_family_and_skips_reserved_offsets():
    network = ip_network("::/125")
    reserved = frozenset({0, 1, 5, 7})

    assert project_pool_usage(network, reserved, 4, [3, 1, 5, 0], free_limit=50) == WireGuardPoolUsage(
        4, 1, 3, ["::3", "::4", "::6"]
    )


@pytest.mark.parametrize("subnet", ["192.0.2.0/31", "192.0.2.1/32", "::/127", "::1/128"])
def test_wireguard_usage_keeps_zero_capacity_for_tiny_networks(subnet):
    assert project_pool_usage(ip_network(subnet), frozenset(), 1, [], free_limit=20) == WireGuardPoolUsage(0, 0, 0, [])


def test_ipv6_large_pool_only_calculates_bounded_first_free_preview():
    network = ip_network("fd77::/64")
    reserved = frozenset({0, 1, 2, 2**64 - 1})

    assert project_pool_usage(network, reserved, 1, [], free_limit=2) == WireGuardPoolUsage(
        2**64 - 4, 0, 2**64 - 4, ["fd77::3", "fd77::4"]
    )
