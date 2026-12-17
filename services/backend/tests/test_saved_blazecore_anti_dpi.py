"""Manual and automatic Anti-DPI live in the encrypted native Core, never in the browser."""

import asyncio
import json
from copy import deepcopy

import pytest
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_native_gate.adapters.document import validate_native_entries
from app.core_configs_catalog.adapters import editor as cores, repository as saved_repository
from app.core_configs_catalog.domain import anti_dpi, linked_native_route, local_proxy_entry, public_native_routes
from app.core_editor_draft import adapters as draft_editor
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import (
    AntiDpiAutomaticInput,
    AntiDpiManualInput,
    AntiDpiManualRebindInput,
    AntiDpiProfileInput,
    EditorDocumentInput,
)
from tests.core_editor_fixtures import modern_draft, read_modern_entries


def listener(name: str, port: int) -> dict:
    return local_proxy_entry(name, "socks", port, "test-user", "synthetic-password")


def test_anti_dpi_manual_profile_is_native_global_plus_named_direct_outbound():
    original = [listener("in-a", 32311)]
    with_profile = anti_dpi.upsert_profile(original, name="tls-small", strategy="tls_record_split",
                                           options={"record_split_offsets": [4, 12]})
    assert with_profile[0] == {"global_settings": {"anti_dpi_profiles": {
        "tls-small": {"strategy": "tls_record_split", "record_split_offsets": [4, 12]},
    }}}
    assert original == [listener("in-a", 32311)]
    with_manual = anti_dpi.create_direct_outbound(with_profile, name="direct-tls", binding="tls-small")
    assert with_manual[-1] == {"client_group": "direct-tls", "client_chain": "direct", "anti_dpi": "tls-small"}
    assert validate_native_entries(with_manual, {}) == ["in-a"]
    graph = public_native_routes(with_manual)
    assert graph["groups"][0]["strategy"] == "anti-dpi Direct"
    assert not graph["groups"][0]["editable_policy"]
    assert graph["groups"][0]["protocols"] == ["direct"]
    linked = linked_native_route(with_manual, "in-a", "group", "direct-tls")
    assert linked[-1] == with_manual[-1]
    assert linked[1]["rules"][0]["client_chain"] == "direct-tls"
    with pytest.raises(anti_dpi.AntiDpiError, match="still used"):
        anti_dpi.remove_profile(linked, "tls-small")
    with pytest.raises(ValueError, match="unknown profile"):
        validate_native_entries([with_manual[-1], original[0]], {})
    assert "synthetic-password" not in json.dumps(anti_dpi.public_overview(with_manual))
    assert "global_settings" not in json.dumps(anti_dpi.public_overview(with_manual))

    tcp_only = anti_dpi.create_direct_outbound(with_profile, name="direct-tcp-only", binding="tls-small")
    assert tcp_only[-1]["anti_dpi"] == "tls-small"
    assert validate_native_entries(tcp_only, {}) == ["in-a"]
    assert "tls-small" in anti_dpi.public_overview(tcp_only)["manual"][0]["profile"]
    tcp_udp = anti_dpi.upsert_profile(with_profile, name="quic-repeat", strategy="quic_initial_repeat",
                                      options={})
    both = anti_dpi.create_direct_outbound(tcp_udp, name="direct-dual", binding={"tcp": "tls-small", "udp": "quic-repeat"})
    assert both[-1]["anti_dpi"] == {"tcp": "tls-small", "udp": "quic-repeat"}
    assert validate_native_entries(both, {}) == ["in-a"]
    for invalid_binding in ({"tcp": "tls-small"}, {"udp": "quic-repeat"},
                            {"tcp": {"tls": {"action": "pass"}}}):
        with pytest.raises(ValueError, match="requires a valid profile binding"):
            validate_native_entries([*tcp_udp, {"client_group": "invalid", "client_chain": "direct",
                                                "anti_dpi": invalid_binding}], {})
    imported = [*tcp_udp, {"client_group": "nested-native", "client_chain": "direct",
                           "anti_dpi": {"tcp": {"tls": "tls-small", "http": {"action": "pass"}},
                                         "udp": {"quic": "quic-repeat", "unmatched": "reject"}}}]
    assert validate_native_entries(imported, {}) == ["in-a"]
    inline = deepcopy(imported)
    inline[-1]["client_chain"] = {"protocol": {"type": "direct"},
                                  "tcp_settings": {"no_delay": True}}
    assert validate_native_entries(inline, {}) == ["in-a"]
    assert public_native_routes(inline)["groups"][0]["strategy"] == "anti-dpi Direct"
    with pytest.raises(anti_dpi.AntiDpiError, match="still used"):
        anti_dpi.remove_profile(imported, "tls-small")


def test_anti_dpi_direct_rebinding_supports_protocol_maps_and_preserves_routed_group():
    original = anti_dpi.upsert_profile([listener("in-a", 32311)], name="tcp-a",
                                      strategy="tls_record_split", options={})
    original = anti_dpi.upsert_profile(original, name="tcp-b",
                                       strategy="tcp_write_split", options={})
    original = anti_dpi.upsert_profile(original, name="udp-a",
                                       strategy="quic_initial_repeat", options={})
    protocol_binding = {"tcp": {"tls": "tcp-a", "http": {"action": "pass"}},
                        "udp": {"quic": "udp-a", "unmatched": "reject"}}
    original = anti_dpi.create_direct_outbound(original, name="direct-managed", binding=protocol_binding)
    assert validate_native_entries(original, {}) == ["in-a"]
    overview = anti_dpi.public_overview(original)
    assert overview["manual"][0] == {"name": "direct-managed", "profile": "protocol map",
                                      "editable": True, "binding": protocol_binding}
    assigned = linked_native_route(original, "in-a", "group", "direct-managed")
    switched = anti_dpi.update_direct_outbound(assigned, name="direct-managed",
                                                binding={"tcp": {"tls": "tcp-b", "http": {"action": "reject"}},
                                                         "udp": {"quic": "udp-a", "unmatched": "pass"}})
    assert switched[1] == assigned[1]  # saved inbound and its route must not be rewritten
    assert switched[-1]["client_group"] == "direct-managed"
    assert switched[-1]["anti_dpi"]["tcp"]["tls"] == "tcp-b"
    assert validate_native_entries(switched, {}) == ["in-a"]
    assert assigned[-1]["anti_dpi"] == protocol_binding
    assert anti_dpi.update_direct_outbound(switched, name="direct-managed", binding="tcp-b")[-1]["anti_dpi"] == "tcp-b"
    for invalid in ({"tcp": "tcp-a"}, {"udp": "udp-a"}, {"tcp": {"tls": "udp-a"}},
                    {"udp": {"quic": "tcp-a"}}, {"tcp": {"http": {"action": "forward"}}},
                    {"tcp": {"http": "private.example"}}):
        with pytest.raises(anti_dpi.AntiDpiError):
            anti_dpi.update_direct_outbound(assigned, name="direct-managed", binding=invalid)
    imported = deepcopy(assigned)
    imported[-1]["extra_unrecognized_native"] = "secret.imported.example"
    public = anti_dpi.public_overview(imported)
    assert public["manual"][0]["binding"] is None and not public["manual"][0]["editable"]
    assert "secret.imported.example" not in json.dumps(public)
    with pytest.raises(anti_dpi.AntiDpiError, match="Custom native"):
        anti_dpi.update_direct_outbound(imported, name="direct-managed", binding="tcp-a")
    with pytest.raises(ValidationError):
        AntiDpiManualRebindInput(expected_revision="4", binding="tcp-b")
    assert AntiDpiManualRebindInput(expected_revision=4, binding="tcp-b").binding == "tcp-b"


def test_anti_dpi_automatic_https_and_http3_are_transport_scoped_and_reversible():
    source = [listener("tcp-socks", 32311), listener("udp-socks", 32312)]
    source = anti_dpi.upsert_profile(source, name="tls-small", strategy="tls_record_split",
                                     options={"record_split_offsets": [4]})
    source = anti_dpi.upsert_profile(source, name="tls-large", strategy="tls_record_split",
                                     options={"record_split_offsets": [12]})
    source = anti_dpi.upsert_profile(source, name="quic-repeat", strategy="quic_initial_repeat",
                                     options={"repeat_copies": 2})
    original = deepcopy(source)
    next_ = anti_dpi.configure_automatic(source, inbound="tcp-socks", target="https://owned.example/health?nonce=abc",
                                        profiles=["tls-small", "tls-large"], fallback="tls-small")
    rules = next_[1]["rules"]
    assert len(rules) == 2
    assert rules[0] == {
        "conditions": {"all": [{"network": "tcp"}, {"domain": ["owned.example"]}]},
        "action": "allow", "client_chain": "direct",
        "anti_dpi_auto": {"target": "https://owned.example/health?nonce=abc",
                          "profiles": ["tls-small", "tls-large"], "fallback_profile": "tls-small"},
    }
    assert rules[1] == original[1]["rules"][0]
    assert validate_native_entries(next_, {}) == ["tcp-socks", "udp-socks"]
    auto_route = next(item for item in public_native_routes(next_)["inbounds"]
                      if item["name"] == "tcp-socks")
    assert auto_route["mode"] == "anti-dpi-auto" and not auto_route["editable"]
    assert auto_route["group_name"] is None
    overview = anti_dpi.public_overview(next_)
    assert overview["automatic"] == [{"inbound": "tcp-socks", "transport": "https",
                                      "profiles": ["tls-small", "tls-large"]}]
    assert "owned.example" not in json.dumps(overview)
    assert "abc" not in json.dumps(overview)
    with pytest.raises(anti_dpi.AntiDpiError, match="still used"):
        anti_dpi.remove_profile(next_, "tls-small")
    udp = anti_dpi.configure_automatic(next_, inbound="udp-socks", target="https://quic.owned.example/health",
                                       transport="http3", profiles=["quic-repeat"])
    assert udp[2]["rules"][0]["conditions"]["all"][0] == {"network": "udp"}
    assert udp[2]["rules"][0]["anti_dpi_auto"]["transport"] == "http3"
    assert validate_native_entries(udp, {}) == ["tcp-socks", "udp-socks"]
    removed = anti_dpi.configure_automatic(udp, inbound="tcp-socks", target="", profiles=[], clear=True)
    assert removed[1]["rules"] == original[1]["rules"]
    assert removed[2] == udp[2]
    assert original[1]["rules"] == [listener("tcp-socks", 32311)["rules"][0]]


def test_anti_dpi_rejects_bad_options_automatic_targets_and_unmanaged_routes():
    for _key, definition in (
        ("offsets", {"strategy": "tls_record_split", "record_split_offsets": [4, 4]}),
        ("length", {"strategy": "tcp_write_split", "first_write_bytes": 0}),
        ("insecure", {"strategy": "tls_record_split", "secret_url": "https://private.example"}),
        ("delay", {"strategy": "tcp_write_split", "first_write_bytes": 8, "inter_write_delay_ms": 101}),
        ("copies", {"strategy": "quic_initial_repeat", "repeat_copies": 3}),
    ):
        with pytest.raises(anti_dpi.AntiDpiError):
            anti_dpi.profile_definition(definition.pop("strategy"), definition)
    src = anti_dpi.upsert_profile([listener("in-a", 32311)], name="tcp-one",
                                  strategy="tls_record_split", options={})
    src = anti_dpi.upsert_profile(src, name="udp-one", strategy="quic_initial_repeat", options={})
    for url in ("http://owned.example/health", "https://user:pass@owned.example/health",
                "https://owned.example/health#secret", "https://bad..example/health"):
        with pytest.raises(anti_dpi.AntiDpiError):
            anti_dpi.configure_automatic(src, inbound="in-a", target=url, profiles=["tcp-one"])
    with pytest.raises(anti_dpi.AntiDpiError, match="incompatible"):
        anti_dpi.configure_automatic(src, inbound="in-a", target="https://owned.example/health",
                                     profiles=["udp-one"])
    with pytest.raises(anti_dpi.AntiDpiError, match="incompatible"):
        anti_dpi.configure_automatic(src, inbound="in-a", target="https://owned.example/health",
                                     profiles=["tcp-one"], transport="http3")
    with pytest.raises(anti_dpi.AntiDpiError, match="DIRECT fallback"):
        anti_dpi.configure_automatic(linked_native_route(
            anti_dpi.create_direct_outbound(src, name="manual-direct", binding="tcp-one"),
            "in-a", "group", "manual-direct"),
            inbound="in-a", target="https://owned.example/health", profiles=["tcp-one"])
    for settings in ({"record_version": ["tls12"]}, {"record_version": {"unexpected": "tls12"}}):
        with pytest.raises(anti_dpi.AntiDpiError):
            anti_dpi.profile_definition("tls_client_hello_record_version", settings)
    with pytest.raises(anti_dpi.AntiDpiError):
        anti_dpi.profile_definition("tcp_pipeline", {"prepare": {"strategy": ["tls_record_split"]}})
    pipeline = anti_dpi.profile_definition("tcp_pipeline", {})
    assert pipeline["prepare"]["strategy"] == "tls_record_split"
    assert pipeline["tcp_write_split"]["first_write_bytes"] == 32
    with pytest.raises(anti_dpi.AntiDpiError, match="one prepare"):
        anti_dpi.profile_definition("tcp_pipeline", {"prepare": {"strategy": "tls_record_split"},
                                                   "tcp_write_split": {"first_write_bytes": 32},
                                                   "tcp_hostname_split": {"points": ["middle"]}})
    with pytest.raises(anti_dpi.AntiDpiError, match="already present"):
        anti_dpi.upsert_profile(src, name="tcp-one", strategy="tls_record_split", options={})
    with pytest.raises(anti_dpi.AntiDpiError, match="does not exist"):
        anti_dpi.remove_profile(src, "missing")
    with pytest.raises(ValidationError):
        AntiDpiProfileInput(expected_revision="2", name="bad", strategy="tls_record_split")
    with pytest.raises(ValidationError):
        AntiDpiAutomaticInput(expected_revision=2, target="https://owned.example/", profiles=[])
    with pytest.raises(ValidationError):
        AntiDpiManualInput(expected_revision=2, name="named")
    malformed = deepcopy(src)
    malformed.insert(1, {"global_settings": {"anti_dpi_profiles": {"another": {"strategy": "tls_record_split"}}}})
    with pytest.raises(ValueError, match="one global"):
        validate_native_entries(malformed, {})


def test_anti_dpi_saved_core_cas_ciphertext_and_node_separation(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'anti-dpi.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Anti-DPI profile Core")
                identifier = saved["id"]
                await native_fields.append_saved_native_entries(db, identifier, 1, [listener("socks-a", 32311)])
                added = await native_fields.modify_saved_anti_dpi(db, identifier, 2, "create_profile",
                                                           name="tls-small", strategy="tls_record_split",
                                                           options={"record_split_offsets": [4]})
                assert added["revision"] == 3
                manual = await native_fields.modify_saved_anti_dpi(db, identifier, 3, "create_direct",
                                                            name="protected-direct", binding="tls-small")
                assert manual["revision"] == 4
                row = await saved_repository.saved_row(db, identifier)
                assert "tls-small" not in row["encrypted_native_config"]
                assert "anti_dpi" not in row["encrypted_native_config"]
                assert len(read_modern_entries(row["encrypted_native_config"])) == 3
                listing = await cores.list_saved_anti_dpi(db, identifier)
                assert listing["revision"] == 4
                assert listing["profiles"][0]["options"] == {"record_split_offsets": [4]}
                with pytest.raises(cores.SavedConfigurationError, match="changed"):
                    await native_fields.modify_saved_anti_dpi(db, identifier, 3, "remove_profile", name="tls-small")
                with pytest.raises(anti_dpi.AntiDpiError, match="still used"):
                    await native_fields.modify_saved_anti_dpi(db, identifier, 4, "remove_profile", name="tls-small")
                await db.rollback()
                assigned = await native_fields.modify_saved_anti_dpi(db, identifier, 4, "set_automatic",
                                                             inbound="socks-a", target="https://owned.example/health",
                                                             profiles=["tls-small"])
                assert assigned["revision"] == 5
                assert "owned.example" not in json.dumps(await cores.list_saved_anti_dpi(db, identifier))
                assert not await saved_repository.list_assignments(db, identifier)
                await db.rollback()
                restored = await native_fields.modify_saved_anti_dpi(db, identifier, 5, "set_automatic",
                                                             inbound="socks-a", target="", profiles=[], clear=True)
                assert restored["revision"] == 6
                assert read_modern_entries((await saved_repository.saved_row(db, identifier))["encrypted_native_config"])[1]["rules"] == listener("socks-a", 32311)["rules"]
                more = await native_fields.modify_saved_anti_dpi(db, identifier, 6, "create_profile",
                                                       name="tls-alternate", strategy="tls_record_split",
                                                       options={"record_split_offsets": [12]})
                assert more["revision"] == 7
                rebound = await native_fields.modify_saved_anti_dpi(db, identifier, 7, "update_direct",
                                                          name="protected-direct", binding="tls-alternate")
                assert rebound["revision"] == 8
                assert (await cores.list_saved_anti_dpi(db, identifier))["manual"][0]["binding"] == "tls-alternate"
                assert read_modern_entries((await saved_repository.saved_row(db, identifier))["encrypted_native_config"])[-1]["anti_dpi"] == "tls-alternate"
                with pytest.raises(cores.SavedConfigurationError, match="changed"):
                    await native_fields.modify_saved_anti_dpi(db, identifier, 7, "update_direct",
                                                     name="protected-direct", binding="tls-small")
                assert not await saved_repository.list_assignments(db, identifier)
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_anti_dpi_strategy_parameters_match_native_schema_limits_and_conflicts():
    invalid = (
        ("quic_initial_repeat", {"repeat_window_ms": 301}),
        ("quic_initial_repeat", {"max_repeat_payload_bytes": 32769}),
        ("quic_initial_repeat", {"repeat_delay_ms": 101}),
        ("quic_initial_repeat", {"repeat_hop_limit": 256}),
        ("quic_initial_reorder", {"hold_ms": 101}),
        ("quic_initial_reorder", {"max_initial_datagrams": 5}),
        ("quic_initial_reorder", {"initial_order": [1]}),
        ("quic_initial_reorder", {"inter_send_delay_ms": 51}),
        ("http_host_case", {"host_padding_bytes": 2049}),
        ("http_host_case", {"trim_host_ows": True, "move_host_space_to_user_agent": True}),
        ("http_host_case", {}),
        ("tcp_write_split", {"first_write_bytes": 32, "additional_write_boundaries": [16]}),
        ("tcp_hostname_split", {"points": ["start", "middle", "end"],
                                 "write_offsets": [10, 20, 30, 40, 50, 60]}),
        ("tls_record_split", {"record_split_offsets": [1, 2, 3, 4, 5, 6, 7, 8],
                               "sni_split": ["start"]}),
        ("tls_record_split", {"sni_split": ["http_method_end"]}),
        ("tls_record_split", {"sni_split": ["middle", "middle"]}),
        ("tcp_hostname_split", {"points": ["unknown_marker"]}),
        ("tcp_hostname_split", {"points": ["dns_label_start:128"]}),
        ("tcp_hostname_split", {"points": ["tls_extension_start:65536"]}),
        ("tcp_hostname_split", {"points": ["middle", "middle"]}),
        ("tcp_hostname_split", {"points": ["dns_label_start:01", "dns_label_start:1"]}),
        ("tcp_hostname_split", {"points": ["start+01", "start+1"]}),
        ("tcp_hostname_split", {"points": "middle"}),
        ("quic_initial_reorder", {"inter_send_delay_ms": 0}),
    )
    for strategy, options in invalid:
        with pytest.raises(anti_dpi.AntiDpiError):
            anti_dpi.profile_definition(strategy, options)

    valid_reorder = anti_dpi.profile_definition("quic_initial_reorder", {
        "max_initial_datagrams": 3, "initial_order": [3, 1, 2], "hold_ms": 100,
        "inter_send_delay_ms": 50,
    })
    assert valid_reorder["initial_order"] == [3, 1, 2]
    valid_markers = anti_dpi.profile_definition("tcp_hostname_split", {
        "points": ["tls_extension_start:43+1", "dns_label_middle:2-1"],
    })
    assert valid_markers["points"] == ["tls_extension_start:43+1", "dns_label_middle:2-1"]
    valid_pipeline = anti_dpi.profile_definition("tcp_pipeline", {
        "prepare": {"strategy": "http_host_case", "host_spelling": "hOsT"},
        "tcp_hostname_split": {"points": ["middle"], "write_offsets": [12, 24]},
    })
    assert valid_pipeline["prepare"]["host_spelling"] == "hOsT"
    assert valid_pipeline["tcp_hostname_split"]["write_offsets"] == [12, 24]


def test_anti_dpi_pipeline_overrides_defaults_without_two_write_steps():
    selected = anti_dpi.profile_definition("tcp_pipeline", {
        "prepare": {"strategy": "tls_client_hello_coalesce"},
        "tcp_hostname_split": {"points": ["sni_extension_data_start+1"]},
    })
    assert selected == {"strategy": "tcp_pipeline",
                        "prepare": {"strategy": "tls_client_hello_coalesce"},
                        "tcp_hostname_split": {"points": ["sni_extension_data_start+1"]}}
    sni_only = anti_dpi.profile_definition("tls_record_split", {"sni_split": ["middle", "end-1"]})
    assert "record_split_offsets" not in sni_only
    assert sni_only["sni_split"] == ["middle", "end-1"]
    with pytest.raises(anti_dpi.AntiDpiError):
        anti_dpi.profile_definition("tcp_pipeline", {
            "prepare": {"strategy": "tls_record_split", "private_key": "untrusted-hidden-key"},
        })


def test_anti_dpi_imported_nested_options_stay_private_and_updates_fail_closed():
    source = [{"global_settings": {"anti_dpi_profiles": {
        "imported": {"strategy": "tcp_pipeline",
                     "prepare": {"strategy": "tls_record_split", "record_split_offsets": [4],
                                 "private_key": "hidden-native-key"},
                     "tcp_write_split": {"first_write_bytes": 32, "password": "hidden-native-password"}},
        "invalid": {"strategy": "tcp_hostname_split", "points": ["secret.private.example"]},
    }}}, listener("native-imported", 32311)]
    summary = anti_dpi.public_overview(source)
    payload = json.dumps(summary)
    for private in ("hidden-native-key", "hidden-native-password", "secret.private.example"):
        assert private not in payload
    pipeline = next(p for p in summary["profiles"] if p["name"] == "imported")
    assert pipeline["options"]["prepare"]["record_split_offsets"] == [4]
    assert pipeline["options"]["tcp_write_split"] == {"first_write_bytes": 32}
    invalid = next(p for p in summary["profiles"] if p["name"] == "invalid")
    assert "points" not in invalid["options"]
    with pytest.raises(anti_dpi.AntiDpiError, match="Unsupported existing native option"):
        anti_dpi.upsert_profile(source, name="imported", strategy="tcp_pipeline",
                                options=pipeline["options"], replace=True)
    assert source[0]["global_settings"]["anti_dpi_profiles"]["imported"]["prepare"]["private_key"] == "hidden-native-key"


def test_anti_dpi_nested_reference_maps_and_custom_automatic_rules_do_not_get_overwritten():
    profile = anti_dpi.upsert_profile([listener("in-a", 32311)], name="tcp-safe",
                                      strategy="tls_record_split", options={})
    imported = deepcopy(profile)
    imported.append({"client_group": "custom-direct", "client_chain": "direct",
                     "anti_dpi": {"tcp": {"tls": "tcp-safe", "unmatched": "pass"}}})
    assert validate_native_entries(imported, {}) == ["in-a"]
    assert anti_dpi.public_overview(imported)["manual"][0]["profile"] == "protocol map"
    malformed = deepcopy(imported)
    malformed[-1]["anti_dpi"]["tcp"]["unmatched"] = ["secret-in-malformed-map"]
    with pytest.raises(ValueError, match="profile binding"):
        validate_native_entries(malformed, {})
    with pytest.raises(anti_dpi.AntiDpiError, match="still used"):
        anti_dpi.remove_profile(imported, "tcp-safe")
    only_policy = deepcopy(profile)
    only_policy[0]["global_settings"]["anti_dpi_profiles"]["pass"] = {"strategy": "tls_client_hello_coalesce"}
    only_policy.append({"client_group": "tcp-unmatched", "client_chain": "direct",
                        "anti_dpi": {"tcp": {"tls": "tcp-safe", "unmatched": "pass"}}})
    # The policy action `pass` is not a reference to a profile named `pass`.
    detached = anti_dpi.remove_profile(only_policy, "pass")
    assert "pass" not in detached[0]["global_settings"]["anti_dpi_profiles"]
    imported[1]["rules"] = [{
        "conditions": {"all": [{"network": "tcp"}, {"domain": ["owned.example"]}]},
        "action": "allow", "client_chain": "direct",
        "anti_dpi_auto": {"target": "https://owned.example/health", "profiles": ["tcp-safe"],
                          "ca_pem": "external-ca-reference"},
    }, imported[1]["rules"][0]]
    projection = anti_dpi.public_overview(imported)
    assert projection["automatic"] == []
    assert next(item for item in public_native_routes(imported)["inbounds"]
                if item["name"] == "in-a")["mode"] == "custom"
    assert "external-ca-reference" not in json.dumps(projection)
    with pytest.raises(anti_dpi.AntiDpiError, match="DIRECT fallback"):
        anti_dpi.configure_automatic(imported, inbound="in-a", target="https://owned.example/health",
                                     profiles=["tcp-safe"])
    assert imported[1]["rules"][0]["anti_dpi_auto"]["ca_pem"] == "external-ca-reference"


def test_editor_document_anti_dpi_commands_are_typed_and_order_dependencies(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, anti_dpi_changes=[{
            "operation": "anti_dpi_profile_create", "name": "bad", "strategy": "tls_record_split",
            "options": {}, "unexpected": True,
        }])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, anti_dpi_changes=[{
            "operation": "anti_dpi_automatic_set", "inbound": "socks-a",
            "target": "https://owned.example/health", "profiles": [], "transport": "https",
        }])

    async def exercise():
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'anti-dpi-document.db'}")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Anti-DPI unified Draft")
                identifier = saved["id"]
                await native_fields.append_saved_native_entries(db, identifier, 1, [listener("socks-a", 32311)])
                create = [
                    {"operation": "anti_dpi_profile_create", "name": "tcp-small",
                     "strategy": "tls_record_split", "options": {"record_split_offsets": [4, 12]}},
                    {"operation": "anti_dpi_profile_create", "name": "udp-repeat",
                     "strategy": "quic_initial_repeat", "options": {"repeat_copies": 2}},
                    {"operation": "anti_dpi_direct_create", "name": "direct-anti",
                     "binding": {"tcp": "tcp-small", "udp": "udp-repeat"}},
                    {"operation": "anti_dpi_automatic_set", "inbound": "socks-a",
                     "target": "https://owned.example/health?nonce=secret",
                     "profiles": ["tcp-small"], "transport": "https", "fallback": "tcp-small"},
                ]
                preview = await draft_editor.preview_saved_editor_document(
                    db, identifier, 2, anti_dpi_changes=create,
                )
                assert preview["revision"] == 2
                assert [item["name"] for item in preview["anti_dpi"]["profiles"]] == ["tcp-small", "udp-repeat"]
                assert preview["anti_dpi"]["manual"][0]["binding"] == {"tcp": "tcp-small", "udp": "udp-repeat"}
                assert preview["anti_dpi"]["automatic"] == [{
                    "inbound": "socks-a", "transport": "https", "profiles": ["tcp-small"],
                }]
                assert "owned.example" not in str(preview)
                assert "nonce=secret" not in str(preview)
                assert (await saved_repository.saved_row(db, identifier))["revision"] == 2

                created = await draft_editor.update_saved_editor_document(
                    db, identifier, 2, anti_dpi_changes=create,
                )
                assert created["revision"] == 3
                with pytest.raises(anti_dpi.AntiDpiError, match="Detach active"):
                    await draft_editor.preview_saved_editor_document(db, identifier, 3, anti_dpi_changes=[{
                        "operation": "anti_dpi_profile_update", "name": "tcp-small",
                        "strategy": "quic_initial_repeat", "options": {"repeat_copies": 2},
                    }])

                cleanup = [
                    {"operation": "anti_dpi_direct_update", "name": "direct-anti", "binding": "udp-repeat"},
                    {"operation": "anti_dpi_automatic_remove", "inbound": "socks-a"},
                    {"operation": "anti_dpi_profile_remove", "name": "tcp-small"},
                ]
                preview = await draft_editor.preview_saved_editor_document(
                    db, identifier, 3, anti_dpi_changes=cleanup,
                )
                assert [item["name"] for item in preview["anti_dpi"]["profiles"]] == ["udp-repeat"]
                assert preview["anti_dpi"]["manual"][0]["binding"] == "udp-repeat"
                assert preview["anti_dpi"]["automatic"] == []
                assert (await saved_repository.saved_row(db, identifier))["revision"] == 3

                changed = await draft_editor.update_saved_editor_document(
                    db, identifier, 3, anti_dpi_changes=cleanup,
                )
                assert changed["revision"] == 4
                row = await saved_repository.saved_row(db, identifier)
                assert row["revision"] == 4
                entries = read_modern_entries(row["encrypted_native_config"])
                assert anti_dpi._profile_names(entries) == {
                    "udp-repeat": {"strategy": "quic_initial_repeat", "repeat_copies": 2},
                }
                assert next(item for item in entries if item.get("client_group") == "direct-anti")["anti_dpi"] == "udp-repeat"
                assert next(item for item in entries if item.get("name") == "socks-a")["rules"] == [
                    listener("socks-a", 32311)["rules"][0],
                ]
                assert "owned.example" not in row["encrypted_native_config"]
                assert await saved_repository.list_assignments(db, identifier) == []
        finally:
            await engine.dispose()

    asyncio.run(exercise())
