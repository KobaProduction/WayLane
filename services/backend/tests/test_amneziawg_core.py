"""AWG3.1 core validation, client export, and old-node fail-closed behavior."""
import base64
import io
import zipfile

import pytest

from app.core_runtime.adapters.keypair import generate_wireguard_keypair
from app.models.core import CoreCreate
from app.models.subscription import SubscriptionInboundData, TCPTransportConfig, TLSConfig
from app.subscription.adapters.renderers.wireguard import WireGuardConfiguration


@pytest.mark.parametrize("engine", ["wireguard", "amneziawg", "amneziavpn"])
def test_retired_standalone_engine_options_are_not_numeric_core_creates(engine):
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        CoreCreate(type="wg", config={"engine": engine})


def test_native_awg_listener_projects_to_archive_and_reserves_manual_peer():
    from app.core_configs_catalog.adapters.wireguard_inventory import _interface
    from app.core_runtime.adapters.keypair import get_wireguard_public_key
    from app.db.crud.wireguard import _create_namespace, _take_offset
    from app.db.crud.wireguard_device_pools import shared_pool_entries
    from app.db.models import WireGuardSubnet
    from app.host_rendering.adapters.inbounds import _listener
    from app.host_rendering.adapters.projection import _wireguard_options
    from app.models.host import WireGuardHostOverrides
    from tests.test_saved_blazecore_wireguard_editor import sample

    entry = sample(awg=True)
    network, rows = next(iter(shared_pool_entries([_interface(entry)]).items()))
    pool = WireGuardSubnet(network=network, next_offset=1, free_offsets=[])
    assert _take_offset(_create_namespace(network, rows), pool) == 3
    source = _listener(entry)
    assert source["public_key"] == get_wireguard_public_key(entry["protocol"]["private_key"])
    inbound = SubscriptionInboundData.model_construct(
        remark="AWG", inbound_tag=entry["name"], protocol="wireguard", address="example.invalid",
        port=source["port"], network="udp", tls_config=TLSConfig(), transport_config=TCPTransportConfig(),
        **_wireguard_options(WireGuardHostOverrides(), source),
    )
    client_key, _ = generate_wireguard_keypair()
    generator = WireGuardConfiguration()
    generator.add("AWG", "example.invalid", inbound, {"private_key": client_key, "peer_ips": ["10.77.0.3/32"]})
    with zipfile.ZipFile(io.BytesIO(generator.render())) as archive:
        content = archive.read(archive.namelist()[0]).decode()
    assert "Address = 10.77.0.3/32" in content and "H4 = 401" in content
    assert "S1 = 12" in content and "Endpoint = example.invalid:51821" in content
    assert entry["protocol"]["private_key"] not in content


def test_two_amnezia_servers_export_only_their_own_keys_addresses_and_obfuscation():
    from app.blazecore_native_gate.adapters.document import validate_document_entries
    from app.core_catalog_fields.domain.codec import project_record, source_record
    from app.core_configs_catalog.domain.wireguard import new_wg_listener
    from app.host_rendering.adapters.inbounds import _listeners
    from app.host_rendering.adapters.projection import _wireguard_options
    from app.models.host import WireGuardHostOverrides
    from app.subscription.adapters.renderers.share import _host_user_settings

    client, client_public = generate_wireguard_keypair()
    addresses = ["10.77.0.2/32", "10.78.0.2/32"]
    entries, expected = [], {}
    for i, address in enumerate(addresses):
        private, public = generate_wireguard_keypair()
        name = f"awg-{i}"
        entries.append(new_wg_listener(
            name=name, bind_host="0.0.0.0", port=51820 + i, mtu=1408,
            private_key=private, peer_public_key=client_public, peer_allowed_ip=address,
            address=f"10.{77 + i}.0.1/16",
            amnezia={"version": "3.1", "s1": 12 + i, "s2": 24, "h1": 101, "h2": 201, "h3": 301, "h4": 401},
        ))
        expected[name] = (address, public, i)

    restored = project_record(source_record(entries))
    assert validate_document_entries(restored, {}) == sorted(expected)
    generator = WireGuardConfiguration()
    for name, source in _listeners(restored).items():
        inbound = SubscriptionInboundData.model_construct(
            remark=name, inbound_tag=name, protocol="wireguard", address="example.invalid",
            port=source["port"], network="udp", tls_config=TLSConfig(), transport_config=TCPTransportConfig(),
            **_wireguard_options(WireGuardHostOverrides(), source),
        )
        settings = _host_user_settings(inbound, {"wireguard": {"private_key": client, "peer_ips": addresses}})
        generator.add(name, "example.invalid", inbound, settings)
    with zipfile.ZipFile(io.BytesIO(generator.render())) as archive:
        assert len(archive.namelist()) == 2
        profiles = [archive.read(path).decode().splitlines() for path in archive.namelist()]
    for address, public, i in expected.values():
        profile, = [lines for lines in profiles if f"PublicKey = {public}" in lines]
        assert f"Address = {address}" in profile and f"S1 = {12 + i}" in profile
        assert f"Endpoint = example.invalid:{51820 + i}" in profile
        assert addresses[1 - i] not in "\n".join(profile)


def test_awg_client_config_export_has_all_matching_values():
    options = {
        "s1": 16, "s2": 16, "s3": 16, "s4": 16,
        "h1": "100", "h2": "200", "h3": "300", "h4": "400",
        "header_protection_key": base64.b64encode(b"k"*32).decode(),
        "random_trailers": True, "disable_cookies": True,
        "content_padding_addition": "2-12",
    }
    _, server_public = generate_wireguard_keypair()
    inbound = SubscriptionInboundData.model_construct(
        remark="AWG", inbound_tag="awg0", protocol="wireguard",
        address="example.invalid", port=51820, network="udp",
        tls_config=TLSConfig(), transport_config=TCPTransportConfig(),
        wireguard_public_key=server_public,
        wireguard_allowed_ips=["0.0.0.0/0"],
        wireguard_amnezia=options,
    )
    user_private, _ = generate_wireguard_keypair()
    generator = WireGuardConfiguration()
    generator.add("AWG Client", "example.invalid", inbound,
                  {"private_key": user_private, "peer_ips": ["10.90.0.2/32"]})
    with zipfile.ZipFile(io.BytesIO(generator.render())) as archive:
        text = archive.read(archive.namelist()[0]).decode()
    for key, value in (
        ("S1", "16"), ("H1", "100"),
        ("HeaderProtectionKey", options["header_protection_key"]),
        ("RandomTrailers", "on"), ("DisableCookies", "on"),
        ("ContentPaddingAddition", "2-12"),
    ):
        assert f"{key} = {value}" in text
    inbound.wireguard_amnezia = None
    old_gen = WireGuardConfiguration()
    old_gen.add("Legacy", "example.invalid", inbound,
                {"private_key": user_private, "peer_ips": ["10.90.0.2/32"]})
    with zipfile.ZipFile(io.BytesIO(old_gen.render())) as archive:
        old_text = archive.read(archive.namelist()[0]).decode()
    assert "HeaderProtectionKey" not in old_text
    assert "H1 =" not in old_text







def test_awg_profiles_are_not_misadvertised_as_plain_wireguard():
    from app.subscription.adapters.renderers.clash import ClashConfiguration, ClashMetaConfiguration
    from app.subscription.adapters.renderers.links import StandardLinks
    from app.subscription.adapters.renderers.singbox import SingBoxConfiguration
    from app.subscription.adapters.renderers.xray import XrayConfiguration

    private, public = generate_wireguard_keypair()
    inbound = SubscriptionInboundData.model_construct(
        remark="AWG", inbound_tag="awg0", protocol="wireguard",
        address="example.invalid", port=51820, network="udp",
        tls_config=TLSConfig(), transport_config=TCPTransportConfig(),
        wireguard_public_key=public,
        wireguard_allowed_ips=["0.0.0.0/0"],
        wireguard_amnezia={"s1": 16, "h1": "100"},
    )
    settings = {"private_key": private, "peer_ips": ["10.0.0.2/32"]}
    for builder in (ClashConfiguration(), ClashMetaConfiguration(), SingBoxConfiguration()):
        assert builder._build_wireguard("AWG", "example.invalid", inbound, settings) is None
    assert XrayConfiguration()._build_wireguard("example.invalid", inbound, settings) == {}
    assert StandardLinks()._build_wireguard("AWG", "example.invalid", inbound, settings) == ""
