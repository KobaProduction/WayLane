"""One logical inbound survives successive typed transport changes."""

from copy import deepcopy
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.core_configs_catalog.domain.draft_changes import _apply_editor_inbound_changes
from app.routers.saved_core_configs import EditorDocumentInput


def apply(entries, *changes, validate=lambda cert, key: None):
    body = EditorDocumentInput(expected_revision=1, inbound_changes=list(changes))
    return _apply_editor_inbound_changes(entries, [item.model_dump() for item in body.inbound_changes], validate)


def endpoint(protocol, **values):
    return dict(operation="endpoint_edit", direction="inbound", create=True, protocol=protocol,
                name="edge", address="127.0.0.1:18443", **values)


def switch(previous, target, *, confirm=False):
    change = {"operation": "inbound_switch", "previous": previous, "name": "edge", "target": target}
    if confirm:
        change["confirm_access_replacement"] = True
    return change


def packet_up():
    return {"operation": "xhttp_create", "name": "edge", "bind_host": "127.0.0.1", "port": 29443, "path": "/up"}


@pytest.mark.parametrize("protocol", ["vless", "vmess", "trojan"])
def test_tls_wrap_and_unwrap_preserve_credentials_and_routing(protocol):
    credentials = {"password": "fixture"} if protocol == "trojan" else {"uuid": str(uuid4())}
    original = apply([], endpoint(protocol, **credentials))
    original[0]["rules"][0]["client_chain"] = "custom"
    original[0]["dns"] = {"servers": ["localhost"]}
    before = deepcopy(original)
    validated = []
    tls = switch(protocol, endpoint("tls-" + protocol, certificate="certificate", private_key="key"))
    wrapped = apply(original, tls, validate=lambda *pair: validated.append(pair))
    assert validated == [("certificate", "key")]
    assert original == before
    assert wrapped[0]["protocol"]["default_target"]["protocol"] == before[0]["protocol"]
    assert apply(wrapped, switch("tls-" + protocol, endpoint(protocol))) == before
    assert len(wrapped) == 3


def test_switch_respects_shared_pem_and_listener_identity():
    original = apply([], endpoint("tls-vless", uuid=str(uuid4()), certificate="cert", private_key="key"))
    original.append({"name": "another", "protocol": {"type": "tls", "default_target": {"cert": "edge-cert"}}})
    changed = apply(original, switch("tls-vless", packet_up(), confirm=True))
    assert changed[0]["protocol"]["type"] == "xhttp"
    assert [entry["pem"] for entry in changed if "pem" in entry] == ["edge-cert"]
    assert changed[0]["rules"] == original[0]["rules"]


def test_create_and_switch_in_same_document_revision():
    change = switch("xhttp", endpoint("vless", uuid=str(uuid4())), confirm=True)
    result = apply([], packet_up(), change)
    assert result[0]["protocol"]["type"] == "vless"
    assert len(result) == 1
    assert apply(result, switch("vless", packet_up(), confirm=True)) == apply([], packet_up())


def test_reality_switch_preserves_routing_and_replaces_transport_credentials():
    reality = {
        "operation": "reality_create", "name": "edge", "bind_host": "127.0.0.1", "port": 30443,
        "sni": "edge.example.org", "destination": "edge.example.org:443", "private_key": "A" * 43,
        "short_id": "aa", "managed_users": True,
    }
    original = apply([], packet_up())
    original[0]["rules"][0]["client_chain"] = "custom"
    changed = apply(original, switch("xhttp", reality, confirm=True))
    assert changed[0]["address"] == "127.0.0.1:30443"
    assert changed[0]["rules"] == original[0]["rules"]
    assert "edge.example.org" in changed[0]["protocol"]["reality_targets"]
    assert apply(changed, switch("reality", packet_up(), confirm=True)) == original
    plain = apply(changed, switch("reality", endpoint("vless", uuid=str(uuid4())), confirm=True))
    assert plain[0]["protocol"]["type"] == "vless"
    assert "reality_targets" not in plain[0]["protocol"]


def test_no_cross_protocol_or_stale_switches():
    entries = apply([], endpoint("vmess", uuid=str(uuid4())))
    for change in (switch("vmess", packet_up()), switch("vless", packet_up(), confirm=True),
                   switch("vmess", endpoint("tls-vmess", certificate="c", private_key="k") | {"name": "other"}),
                   switch("vmess", endpoint("tls-vmess")), switch("vmess", endpoint("vmess"))):
        with pytest.raises(ValueError):
            apply(entries, change)
    with pytest.raises(ValidationError):
        apply(entries, endpoint("vmess") | {"direction": "outbound"})


def test_replacing_private_xhttp_decryption_requires_confirmation():
    original = apply([], packet_up())
    original[0]["protocol"]["protocol"]["decryption"] = "private-fixture"
    before = deepcopy(original)
    target = endpoint("vless", uuid=str(uuid4()))
    with pytest.raises(ValueError, match="Confirm replacement"):
        apply(original, switch("xhttp", target))
    assert original == before
    result = apply(original, switch("xhttp", target, confirm=True))
    assert result[0]["protocol"]["type"] == "vless"
    assert not result[0]["protocol"].get("managed_users")


def test_managed_xhttp_cannot_silently_replace_static_vless():
    original = apply([], endpoint("vless", uuid=str(uuid4())))
    original[0]["protocol"]["udp_enabled"] = True
    before = deepcopy(original)
    with pytest.raises(ValueError, match="Confirm replacement"):
        apply(original, switch("vless", packet_up()))
    assert original == before
    result = apply(original, switch("vless", packet_up(), confirm=True))
    assert result[0]["protocol"]["protocol"] == {
        "type": "vless", "managed_users": True, "decryption": "none", "udp_enabled": False,
    }
