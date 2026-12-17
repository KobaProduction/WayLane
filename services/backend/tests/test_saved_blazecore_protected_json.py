"""Write-only JSON round-trip preserves unknown native options and sealed credentials."""

import asyncio
import base64
import json
from copy import deepcopy
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.composable_presets import adapters as presets
from app.core_catalog_bindings.adapters import attach
from app.core_configs_catalog.adapters import editor as cores, repository as saved_repository
from app.core_configs_catalog.adapters.native_json_view import (
    MARKER,
    NativeJsonEditError,
    apply_protected_json_document,
    protected_json_document,
)
from app.core_configs_catalog.adapters.preset_bindings import compiled_saved_entries
from app.core_editor_draft import adapters as draft_editor
from app.db.base import Base
from app.routers.saved_core_configs import ProtectedNativeJsonInput
from tests.core_editor_fixtures import append_modern_entries, modern_draft, read_modern_entries


def wireguard_key(seed: int) -> str:
    return base64.b64encode(bytes([seed]) * 32).decode()


def listener() -> dict:
    return {
        "name": "office-socks", "address": "127.0.0.1:31678", "transport": "tcp",
        "protocol": {
            "type": "socks", "username": "synthetic-user", "password": "synthetic-private-password",
            "new_future_schema": {"nested": "unknown-sensitive-value"},
        },
        "rules": [{"conditions": {"any_destination": True}, "action": "allow",
                   "client_chain": {"protocol": {"type": "direct"}}}],
    }


def group() -> dict:
    return {
        "client_group": "vpn-egress", "type": "round-robin",
        "client_chains": [{"chain": [{
            "name": "wg-path", "address": "vpn.example.org:51820",
            "protocol": {"type": "wireguard", "traffic": "raw_ip", "private_key": wireguard_key(2),
                         "public_key": wireguard_key(3), "addresses": ["10.77.0.2/32"],
                         "allowed_ips": ["0.0.0.0/0"], "mtu": 1408,
                         "persistent_keepalive": 25,
                         "amnezia": {"version": "3.1", "s1": 12, "s2": 24,
                                     "h1": 101, "h2": 201, "h3": 301, "h4": 401},
                         "another_future_field": "unknown-future-secret"},
        }]}],
    }


def test_guarded_document_projects_known_fields_and_never_secret_values(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    source = [listener(), group()]
    result = protected_json_document(source, str(uuid4()), 12)
    payload = json.dumps(result)
    assert len(result) == 2
    assert result[0]["name"] == "office-socks"
    assert result[0]["protocol"]["type"] == "socks"
    assert result[0]["protocol"]["password"].keys() == {MARKER}
    assert result[1]["client_chains"][0]["chain"][0]["protocol"]["mtu"] == 1408
    assert result[1]["client_chains"][0]["chain"][0]["protocol"]["private_key"].keys() == {MARKER}
    assert result[1]["client_chains"][0]["chain"][0]["protocol"]["addresses"][0].keys() == {MARKER}
    for private in ("synthetic-private-password", "synthetic-user", "unknown-sensitive-value",
                    "unknown-future-secret", "vpn.example.org:51820", wireguard_key(2), wireguard_key(3)):
        assert private not in payload
    assert "another_future_field" not in payload
    assert "new_future_schema" not in payload
    assert "rules" not in result[0]


def test_guarded_url_test_json_edits_bounded_settings_without_disclosing_probe(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    source_group = group()
    source_group.update({
        "type": "url-test", "url": "https://probe.example.org/generate_204",
        "interval": 300, "timeout": 5000, "tolerance": 50, "lazy": True,
    })
    identifier = str(uuid4())
    source = [source_group]
    guarded = protected_json_document(source, identifier, 7)
    assert guarded[0]["url"].keys() == {MARKER}
    for key in ("interval", "timeout", "tolerance", "lazy"):
        assert guarded[0][key] == source_group[key]
    assert source_group["url"] not in json.dumps(guarded)
    changed = deepcopy(guarded)
    changed[0].update({"interval": 120, "timeout": 8000, "tolerance": 15, "lazy": False})
    updated = apply_protected_json_document(source, changed, identifier, 7)
    assert updated[0]["url"] == source_group["url"]
    assert updated[0]["client_chains"] == source_group["client_chains"]
    for field in ("interval", "timeout", "tolerance", "lazy"):
        assert updated[0][field] == changed[0][field]
    assert source[0]["interval"] == 300
    for field, invalid in (("interval", 4), ("timeout", 99), ("tolerance", -1)):
        altered = deepcopy(guarded)
        altered[0][field] = invalid
        with pytest.raises(NativeJsonEditError):
            apply_protected_json_document(source, altered, identifier, 7)
    url_attack = deepcopy(guarded)
    url_attack[0]["url"] = "https://attacker.example.org/probe"
    with pytest.raises(NativeJsonEditError):
        apply_protected_json_document(source, url_attack, identifier, 7)


def test_guarded_json_edits_only_existing_fields_and_preserves_every_unknown_value(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    source = [listener(), group()]
    identifier = str(uuid4())
    view = protected_json_document(source, identifier, 3)
    edited = deepcopy(view)
    edited[0]["protocol"]["password"] = "new-password-from-operator"
    edited[1]["client_chains"][0]["chain"][0]["address"] = "next.example.org:51821"
    wg = edited[1]["client_chains"][0]["chain"][0]["protocol"]
    wg["mtu"] = 1280
    wg["addresses"][0] = "10.77.0.3/32"
    wg["amnezia"]["h1"] = 1001
    updated = apply_protected_json_document(source, edited, identifier, 3)
    assert source[0]["protocol"]["password"] == "synthetic-private-password"
    assert updated[0]["protocol"]["password"] == "new-password-from-operator"
    assert updated[0]["protocol"]["new_future_schema"] == source[0]["protocol"]["new_future_schema"]
    hop = updated[1]["client_chains"][0]["chain"][0]
    assert hop["address"] == "next.example.org:51821"
    assert hop["protocol"]["mtu"] == 1280
    assert hop["protocol"]["addresses"] == ["10.77.0.3/32"]
    assert hop["protocol"]["amnezia"]["h1"] == 1001
    assert hop["protocol"]["another_future_field"] == "unknown-future-secret"
    assert hop["protocol"]["private_key"] == wireguard_key(2)
    assert hop["protocol"]["public_key"] == wireguard_key(3)
    assert apply_protected_json_document(source, view, identifier, 3) == source


def test_guarded_json_denies_modified_markers_reordering_and_unknown_keys(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    source = [listener(), group()]
    identifier = str(uuid4())
    view = protected_json_document(source, identifier, 1)
    trials = []
    edited = deepcopy(view)
    edited[0]["protocol"]["password"] = deepcopy(edited[0]["protocol"]["username"])
    trials.append(edited)
    edited = deepcopy(view)
    edited.reverse()
    trials.append(edited)
    edited = deepcopy(view)
    edited[0]["name"] = "forged-new-name"
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["type"] = "reality"
    trials.append(edited)
    edited = deepcopy(view)
    edited[0]["protocol"]["new_future_schema"] = "forged-secret"
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"].append(deepcopy(edited[1]["client_chains"][0]["chain"][0]))
    trials.append(edited)
    edited = deepcopy(view)
    edited[0]["protocol"]["password"] = {MARKER: "fake"}
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["public_key"] = "A" * 43
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["amnezia"]["h2"] = 1001
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["amnezia"]["h1"] = 1001
    trials.append(edited)
    edited = deepcopy(view)
    edited[1]["client_chains"][0]["chain"][0]["protocol"]["addresses"][0] = "10.77.0.999/24"
    trials.append(edited)
    for malicious in trials:
        with pytest.raises(NativeJsonEditError):
            apply_protected_json_document(source, malicious, identifier, 1)
    with pytest.raises(NativeJsonEditError):
        apply_protected_json_document(source, view, identifier, 0)
    with pytest.raises(ValidationError):
        ProtectedNativeJsonInput(expected_revision="1", document={"version": 1, "inbounds": {}})
    with pytest.raises(ValidationError):
        ProtectedNativeJsonInput(expected_revision=1, document=view)


def test_guarded_saved_core_json_revisioned_and_bound_preset_is_not_overwritten(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'guarded-json.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native guarded JSON")
                identifier = saved["id"]
                await append_modern_entries(db, identifier, 1, [listener(), group()])
                view = await cores.list_saved_protected_json(db, identifier)
                assert view["revision"] == 2
                assert view["mode"] == "protected-json"
                assert "synthetic-private-password" not in json.dumps(view)
                unchanged = await draft_editor.update_saved_protected_json(db, identifier, 2, view["document"])
                assert unchanged == {"id": identifier, "name": "Native guarded JSON", "revision": 2, "unchanged": True}
                edited = deepcopy(view["document"])
                edited["inbounds"]["office-socks"]["protocol"]["password"] = "new-synthetic-password"
                updated = await draft_editor.update_saved_protected_json(db, identifier, 2, edited)
                assert updated["revision"] == 3
                with pytest.raises(cores.SavedConfigurationError, match="changed"):
                    await draft_editor.update_saved_protected_json(db, identifier, 2, edited)
                row = await saved_repository.saved_row(db, identifier)
                assert "new-synthetic-password" not in row["encrypted_native_config"]
                assert "unknown-future-secret" not in row["encrypted_native_config"]
                data = read_modern_entries(row["encrypted_native_config"])
                assert data[0]["protocol"]["password"] == "new-synthetic-password"
                assert data[1]["client_chains"][0]["chain"][0]["protocol"]["another_future_field"] == "unknown-future-secret"
                block = await presets.create_block(db, engine="blazecore", kind="secret-field",
                                                   name="Shared proxy", document="from-protected-block")
                await attach(db, identifier, 3, block["id"], 1, pin=False,
                             insertion_mode="replace", target_pointer="/0/protocol/password")
                snapshot = await cores.list_saved_protected_json(db, identifier)
                edited = deepcopy(snapshot["document"])
                edited["inbounds"]["office-socks"]["protocol"]["password"] = "illegal-direct-overwrite"
                with pytest.raises(cores.SavedConfigurationError, match="Protected preset target"):
                    await draft_editor.update_saved_protected_json(db, identifier, 4, edited)
                await db.rollback()
                row = await saved_repository.saved_row(db, identifier)
                private = await compiled_saved_entries(db, row, document_v1=True)
                assert private[0]["protocol"]["password"] == "from-protected-block"
                assert await saved_repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def reality_listener_multi_target():
    """The native BlazeCore SNI-keyed shape, not an Xray JSON translation."""
    from copy import deepcopy

    from app.core_configs_catalog.domain.reality import native_reality_entry

    original = native_reality_entry(
        name="reality-north", bind_host="127.0.0.1", port=29443,
        sni="north.example.org", destination="north.example.org:443",
        private_key=base64.urlsafe_b64encode(bytes([31]) * 32).decode().rstrip("="),
        short_id="aabbccdd", vless_user_id=str(uuid4()),
    )
    second = deepcopy(original["protocol"]["reality_targets"]["north.example.org"])
    second["private_key"] = base64.urlsafe_b64encode(bytes([32]) * 32).decode().rstrip("=")
    second["short_ids"] = ["1234", ""]
    second["dest"] = "south.example.org:443"
    second["vision"] = True
    second["max_time_diff"] = 60000
    second["extra_future_option"] = {"sensitive_future_field": "opaque-future-reality-value"}
    original["protocol"]["reality_targets"]["south.example.org"] = second
    return original


def tls_listener_with_named_pem():
    return {
        "name": "tls-main", "address": "127.0.0.1:29444", "transport": "tcp",
        "protocol": {
            "type": "tls", "tls_targets": {
                "secure.example.org": {
                    "cert": "opaque-tls-cert", "key": "opaque-tls-key",
                    "certificate_source": "private-certificate-provider",
                    "client_ca_certs": ["private-client-ca"],
                    "protocol": {"type": "trojan", "password": "synthetic-trojan-secret"},
                    "unrecognized_tls_extension": {"token": "sensitive-unknown-token"},
                },
            },
        },
    }


def test_guarded_reality_targets_are_indexed_and_dns_keys_not_leaked(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    entry = reality_listener_multi_target()
    document_id = str(uuid4())
    projected = protected_json_document([entry], document_id, 7)
    view = projected[0]["protocol"]["reality_targets"]
    assert [item["target_index"] for item in view] == [0, 1]
    assert all("private_key" in item["fields"] for item in view)
    assert all(item["fields"]["private_key"].keys() == {MARKER} for item in view)
    assert all(item["fields"]["dest"].keys() == {MARKER} for item in view)
    assert view[1]["fields"]["short_ids"][0].keys() == {MARKER}
    assert view[1]["fields"]["short_ids"][1].keys() == {MARKER}
    payload = json.dumps(projected)
    for private in ("north.example.org", "south.example.org", "aabbccdd", "opaque-future-reality-value"):
        assert private not in payload
    assert "extra_future_option" not in payload
    assert "user_id" in payload

    changed = deepcopy(projected)
    new_key = base64.urlsafe_b64encode(bytes([14]) * 32).decode().rstrip("=")
    # The target order is stable and lexicographically sorted, not supplied by the browser.
    changed[0]["protocol"]["reality_targets"][1]["fields"]["private_key"] = new_key
    changed[0]["protocol"]["reality_targets"][1]["fields"]["dest"] = "fallback.example.org:8443"
    changed[0]["protocol"]["reality_targets"][1]["fields"]["short_ids"][0] = "beef"
    new_user_id = str(uuid4())
    changed[0]["protocol"]["reality_targets"][1]["fields"]["protocol"]["user_id"] = new_user_id
    changed[0]["protocol"]["reality_targets"][1]["fields"]["vision"] = False
    changed[0]["protocol"]["reality_targets"][1]["fields"]["max_time_diff"] = 45000
    updated = apply_protected_json_document([entry], changed, document_id, 7)[0]
    target = updated["protocol"]["reality_targets"]["south.example.org"]
    assert target["private_key"] == new_key
    assert target["dest"] == "fallback.example.org:8443"
    assert target["short_ids"] == ["beef", ""]
    assert target["protocol"]["user_id"] == new_user_id
    assert target["vision"] is False
    assert target["max_time_diff"] == 45000
    assert target["extra_future_option"] == entry["protocol"]["reality_targets"]["south.example.org"]["extra_future_option"]
    assert updated["protocol"]["reality_targets"]["north.example.org"] == entry["protocol"]["reality_targets"]["north.example.org"]
    assert entry["protocol"]["reality_targets"]["south.example.org"]["dest"] == "south.example.org:443"


def test_guarded_tls_target_edit_preserves_named_pem_and_unknown_attributes(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    original = tls_listener_with_named_pem()
    document_id = str(uuid4())
    view = protected_json_document([original], document_id, 3)
    target = view[0]["protocol"]["tls_targets"][0]["fields"]
    assert target["cert"].keys() == {MARKER}
    assert target["key"].keys() == {MARKER}
    assert target["client_ca_certs"][0].keys() == {MARKER}
    assert target["certificate_source"].keys() == {MARKER}
    dumped = json.dumps(view)
    for private in ("secure.example.org", "opaque-tls-cert", "opaque-tls-key",
                    "private-certificate-provider", "private-client-ca", "synthetic-trojan-secret",
                    "sensitive-unknown-token"):
        assert private not in dumped
    changed = deepcopy(view)
    changed[0]["protocol"]["tls_targets"][0]["fields"]["protocol"]["password"] = "synthetic-new-trojan-password"
    updated = apply_protected_json_document([original], changed, document_id, 3)[0]
    result = updated["protocol"]["tls_targets"]["secure.example.org"]
    assert result["protocol"]["password"] == "synthetic-new-trojan-password"
    assert result["key"] == "opaque-tls-key"
    assert result["cert"] == "opaque-tls-cert"
    assert result["certificate_source"] == "private-certificate-provider"
    assert result["unrecognized_tls_extension"]["token"] == "sensitive-unknown-token"


def test_guarded_reality_and_tls_targets_reject_reorder_invalid_keys_and_vision(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    entry = reality_listener_multi_target()
    id = str(uuid4())
    view = protected_json_document([entry], id, 11)
    for operation in ("reverse", "index", "truncate", "invalid_private_key", "bad_short_id", "bad_dest", "wrong_type"):
        changed = deepcopy(view)
        targets = changed[0]["protocol"]["reality_targets"]
        fields = targets[1]["fields"]
        if operation == "reverse":
            targets.reverse()
        elif operation == "index":
            targets[1]["target_index"] = 0
        elif operation == "truncate":
            targets.pop()
        elif operation == "invalid_private_key":
            fields["private_key"] = wireguard_key(14)
        elif operation == "bad_short_id":
            fields["short_ids"][0] = "badodd"
        elif operation == "bad_dest":
            fields["dest"] = "https://bad.example.org:443"
        elif operation == "wrong_type":
            fields["vision"] = "true"
        with pytest.raises(NativeJsonEditError):
            apply_protected_json_document([entry], changed, id, 11)
    tls = tls_listener_with_named_pem()
    view = protected_json_document([tls], id, 11)
    for key, value in (("cert", "new certificate"), ("key", "replace-key"), ("client_ca_certs", ["malicious"]),
                       ("certificate_source", "some-other-service")):
        changed = deepcopy(view)
        changed[0]["protocol"]["tls_targets"][0]["fields"][key] = value
        with pytest.raises(NativeJsonEditError):
            apply_protected_json_document([tls], changed, id, 11)
    # REALITY Vision must not be enabled with a Trojan inner protocol.
    trojan = reality_listener_multi_target()
    target = trojan["protocol"]["reality_targets"]["south.example.org"]
    target["protocol"] = {"type": "trojan", "password": "synthetic-trojan-secret"}
    target["vision"] = False
    view = protected_json_document([trojan], id, 11)
    edited = deepcopy(view)
    edited[0]["protocol"]["reality_targets"][1]["fields"]["vision"] = True
    with pytest.raises(NativeJsonEditError, match="requires VLESS"):
        apply_protected_json_document([trojan], edited, id, 11)


def test_guarded_nested_extension_names_cannot_escape_structural_allowlist(monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    entry = reality_listener_multi_target()
    entry["protocol"]["name"] = "secret-in-protocol-name"
    entry["protocol"]["default"] = "secret-in-protocol-default"
    target = entry["protocol"]["reality_targets"]["south.example.org"]
    target["name"] = "secret-in-target-name"
    target["default"] = "secret-in-target-default"
    target["protocol"]["name"] = "secret-in-inner-name"
    data = protected_json_document([entry], str(uuid4()), 12)
    payload = json.dumps(data)
    assert '"name": "reality-north"' in payload
    assert '"type": "tls"' in payload
    for secret in ("secret-in-protocol-name", "secret-in-protocol-default",
                   "secret-in-target-name", "secret-in-target-default", "secret-in-inner-name"):
        assert secret not in payload
    assert "name" not in data[0]["protocol"]
    assert "name" not in data[0]["protocol"]["reality_targets"][1]["fields"]
