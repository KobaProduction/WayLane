"""Native matching rules are typed and never expose existing private match values."""

import asyncio
from uuid import UUID

import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.domain import local_proxy_entry
from app.core_configs_catalog.domain.draft_changes import NativeDraftCodecs, apply_draft_changes
from app.core_configs_catalog.domain.routing_rules import (
    change_native_routing_rule,
    public_native_rule_summaries,
)
from app.core_editor_draft.adapters import transform_native_draft
from app.core_editor_draft.domain import Draft
from app.db.base import Base
from app.routers import core_catalog_fields_http as native_fields
from app.routers.saved_core_configs import (
    EditorDocumentInput,
    get_blazecore_native_rules,
    preview_blazecore_editor_document,
    save_blazecore_editor_document,
)
from tests.core_editor_fixtures import modern_draft, read_modern_entries
from tests.database import isolated_engine


def source():
    listener = local_proxy_entry("my-socks", "socks", 31888, "tester", "raw-password")
    group = {"client_group": "vpn-egress", "type": "round-robin",
             "client_chains": [{"chain": [{"name": "edge-a", "address": "edge.example.org:1080",
                         "protocol": {"type": "socks", "password": "unpublished-chain-secret"}}]}]}
    return [listener, group]


def test_complex_native_rules_add_and_remove_without_exposing_matches():
    original = source()
    first = change_native_routing_rule(original, operation="native_rule_add", name="my-socks",
        kind="domain_keyword", values=["sensitive.example.org"], action="block", destination=None)
    second = change_native_routing_rule(first, operation="native_rule_add", name="my-socks",
        kind="ip_cidr", values=["10.42.0.0/16"], action="allow", destination="vpn-egress")
    assert len(second[0]["rules"]) == 3
    assert second[0]["rules"][0]["conditions"] == {"domain_keyword": ["sensitive.example.org"]}
    assert second[0]["rules"][0]["action"] == "block"
    assert second[0]["rules"][1]["client_chain"] == "vpn-egress"
    assert second[0]["rules"][2] == original[0]["rules"][0]
    assert second[0]["protocol"] == original[0]["protocol"]

    public = public_native_rule_summaries(second)
    assert public[0]["editable"] is True
    assert public[0]["rules"][0] == {
        "index": 0, "kind": "domain_keyword", "count": 1, "action": "block",
        "destination": None, "removable": True, "no_resolve": False,
    }
    assert public[0]["rules"][2]["removable"] is False
    for secret in ("sensitive.example.org", "10.42.", "raw-password", "unpublished-chain-secret"):
        assert secret not in str(public)
    restored = change_native_routing_rule(second, operation="native_rule_remove",
                                          name="my-socks", index=0)
    restored = change_native_routing_rule(restored, operation="native_rule_remove",
                                          name="my-socks", index=0)
    assert restored == original
    assert original[0]["rules"] == [original[0]["rules"][0]]


@pytest.mark.parametrize("changes", [
    {"operation": "native_rule_add", "name": "my-socks", "kind": "ip_cidr",
     "values": ["10.43.1.1/16"], "action": "block"},
    {"operation": "native_rule_add", "name": "my-socks", "kind": "ip_cidr",
     "values": ["none"], "action": "block"},
    {"operation": "native_rule_add", "name": "my-socks", "kind": "domain_keyword",
     "values": ["bad keyword"], "action": "block"},
    {"operation": "native_rule_add", "name": "my-socks", "kind": "domain_keyword",
     "values": ["repeat", "repeat"], "action": "block"},
    {"operation": "native_rule_add", "name": "my-socks", "kind": "domain_keyword",
     "values": [{"unsafe": "value"}], "action": "block"},
    {"operation": "native_rule_add", "name": "my-socks", "kind": "domain_keyword",
     "values": ["valid"], "action": "block", "no_resolve": "true"},
    {"operation": "native_rule_add", "name": "my-socks", "kind": "domain_keyword",
     "values": ["bad"], "action": "allow", "destination": "missing-group"},
    {"operation": "native_rule_add", "name": "my-socks", "kind": "domain_keyword",
     "values": ["bad"], "action": "block", "destination": "DIRECT"},
    {"operation": "native_rule_remove", "name": "my-socks", "index": 0},
])
def test_native_rule_rejects_malformed_or_ambiguous_edits(changes):
    with pytest.raises(ValueError):
        change_native_routing_rule(source(), **changes)


def test_native_rules_fail_closed_for_custom_or_automatic_conditions():
    custom = source()
    custom[0]["rules"] = [{
        "conditions": {"unknown_private_match": "secret"},
        "action": "block",
    }, *custom[0]["rules"]]
    projection = public_native_rule_summaries(custom)
    assert projection[0]["editable"] is False
    assert projection[0]["rule_count"] == 2
    assert projection[0]["rules"] == []
    assert "secret" not in str(projection)
    with pytest.raises(ValueError, match="unsupported"):
        change_native_routing_rule(custom, operation="native_rule_add", name="my-socks",
                                   kind="ip_cidr", values=["10.0.0.0/8"], action="block")


def test_single_document_rebinds_fallback_before_adding_conditions():
    """Routing link and extra rules belong to one coherent document Draft."""
    entries = source()
    changed = transform_native_draft(entries, Draft(
        "test-config", 1,
        routing_links=[{"name": "my-socks", "mode": "group", "group_name": "vpn-egress"}],
        rule_changes=[{"operation": "native_rule_add", "name": "my-socks",
                       "kind": "ip_cidr", "values": ["10.42.0.0/16"],
                       "action": "block", "destination": None}],
    ))
    assert changed[0]["rules"][-1]["client_chain"] == "vpn-egress"
    assert changed[0]["rules"][0]["conditions"] == {"ip_cidr": ["10.42.0.0/16"]}
    assert entries[0]["rules"][0] == {"conditions": {"any_destination": True}, "action": "block"}


def test_draft_guard_receives_staged_entries_and_revision_without_writing():
    original = source()
    guard_input = {"revision_guard": "synthetic"}
    calls = []

    def unused(*args):
        pytest.fail("Only the guarded document codec is needed for this draft")

    def guard(entries, edited, config_id, revision):
        assert edited == guard_input
        assert entries[0]["rules"][-1]["client_chain"] == "vpn-egress"
        calls.append((config_id, revision))
        return entries

    draft = Draft(
        "synthetic-document", 8,
        routing_links=[{"name": "my-socks", "mode": "group", "group_name": "vpn-egress"}],
        protected_document=guard_input,
    )
    updated = apply_draft_changes(original, draft, NativeDraftCodecs(unused, unused, guard))
    assert calls == [("synthetic-document", 8)]
    assert updated[0]["rules"][-1]["client_chain"] == "vpn-egress"
    assert original[0]["rules"][-1] == {"conditions": {"any_destination": True}, "action": "block"}


def test_native_rule_retarg_replace_and_move_preserve_hidden_matches_and_fallback():
    original = source()
    first = change_native_routing_rule(
        original, operation="native_rule_add", name="my-socks", kind="domain_keyword",
        values=["protected.example.org"], action="block", destination=None, no_resolve=True,
    )
    second = change_native_routing_rule(
        first, operation="native_rule_add", name="my-socks", kind="ip_cidr",
        values=["10.42.0.0/16"], action="allow", destination="vpn-egress",
    )
    moved = change_native_routing_rule(second, operation="native_rule_move",
                                       name="my-socks", index=1, to_index=0)
    assert moved[0]["rules"][0]["conditions"] == {"ip_cidr": ["10.42.0.0/16"]}
    assert moved[0]["rules"][1]["conditions"] == {"domain_keyword": ["protected.example.org"]}
    assert moved[0]["rules"][1]["no_resolve"] is True
    assert moved[0]["rules"][-1] == original[0]["rules"][-1]
    retargeted = change_native_routing_rule(
        moved, operation="native_rule_retarget", name="my-socks", index=1,
        action="allow", destination="vpn-egress",
    )
    assert retargeted[0]["rules"][1]["conditions"] == {"domain_keyword": ["protected.example.org"]}
    assert retargeted[0]["rules"][1]["client_chain"] == "vpn-egress"
    assert retargeted[0]["rules"][1]["no_resolve"] is True
    assert "protected.example.org" not in str(public_native_rule_summaries(retargeted))
    replaced = change_native_routing_rule(
        retargeted, operation="native_rule_replace", name="my-socks", index=1,
        kind="ip_cidr", values=["172.17.0.0/16"], action="block",
        destination=None, no_resolve=False,
    )
    assert replaced[0]["rules"][1]["conditions"] == {"ip_cidr": ["172.17.0.0/16"]}
    assert replaced[0]["rules"][1]["no_resolve"] is False
    assert retargeted[0]["rules"][1]["conditions"]["domain_keyword"] == ["protected.example.org"]
    fallback_changed = change_native_routing_rule(
        replaced, operation="native_rule_fallback", name="my-socks",
        destination="vpn-egress",
    )
    assert fallback_changed[0]["rules"][-1]["conditions"] == {"any_destination": True}
    assert fallback_changed[0]["rules"][-1]["client_chain"] == "vpn-egress"
    assert fallback_changed[0]["rules"][:-1] == replaced[0]["rules"][:-1]
    assert replaced[0]["rules"][-1] == {"conditions": {"any_destination": True}, "action": "block"}
    for change in (
        {"operation": "native_rule_move", "name": "my-socks", "index": 2, "to_index": 0},
        {"operation": "native_rule_move", "name": "my-socks", "index": 0, "to_index": 2},
        {"operation": "native_rule_replace", "name": "my-socks", "index": 2,
         "kind": "ip_cidr", "values": ["10.0.0.0/8"], "action": "block"},
        {"operation": "native_rule_retarget", "name": "my-socks", "index": 2,
         "action": "block"},
        {"operation": "native_rule_fallback", "name": "my-socks", "destination": "missing-group"},
        {"operation": "native_rule_fallback", "name": "my-socks",
         "destination": "vpn-egress", "action": "block"},
    ):
        with pytest.raises(ValueError):
            change_native_routing_rule(second, **change)


def test_compound_native_rule_document_preview_preserves_rule_order_and_secrets():
    original = source()
    change_list = [
        {"operation": "native_rule_add", "name": "my-socks", "kind": "domain_keyword",
         "values": ["unpublished.example.org"], "action": "block", "destination": None},
        {"operation": "native_rule_add", "name": "my-socks", "kind": "ip_cidr",
         "values": ["10.11.0.0/16"], "action": "allow", "destination": "vpn-egress"},
        {"operation": "native_rule_move", "name": "my-socks", "index": 1, "to_index": 0},
        {"operation": "native_rule_retarget", "name": "my-socks", "index": 1,
         "action": "allow", "destination": "DIRECT", "no_resolve": True},
        {"operation": "native_rule_replace", "name": "my-socks", "index": 0,
         "kind": "ip_cidr", "values": ["192.168.10.0/24"],
         "action": "block", "destination": None},
        {"operation": "native_rule_fallback", "name": "my-socks", "destination": "vpn-egress"},
    ]
    updated = transform_native_draft(original, Draft("synthetic-core", 2, rule_changes=change_list))
    rules = updated[0]["rules"]
    assert [r["action"] for r in rules] == ["block", "allow", "allow"]
    assert rules[0]["conditions"] == {"ip_cidr": ["192.168.10.0/24"]}
    assert rules[1]["conditions"] == {"domain_keyword": ["unpublished.example.org"]}
    assert rules[1]["no_resolve"] is True
    assert rules[-1]["client_chain"] == "vpn-egress"
    assert updated[0]["protocol"] == original[0]["protocol"]
    assert updated[1] == original[1]
    assert original[0]["rules"][-1] == {"conditions": {"any_destination": True}, "action": "block"}
    for secret in ("unpublished.example.org", "192.168.10.0", "raw-password"):
        assert secret not in str(public_native_rule_summaries(updated))


def test_native_rule_input_rejects_invalid_typed_payloads():
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, rule_changes=[
            {"operation": "native_rule_remove", "name": "my-socks", "index": -1},
        ])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, rule_changes=[
            {"operation": "native_rule_add", "name": "my-socks", "kind": "ip_cidr",
             "values": [], "action": "block"},
        ])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, rule_changes=[
            {"operation": "native_rule_remove", "name": "my-socks", "index": 0, "unknown": "secret"},
        ])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, rule_changes=[
            {"operation": "native_rule_move", "name": "my-socks", "index": 0, "to_index": 99},
        ])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, rule_changes=[
            {"operation": "native_rule_replace", "name": "my-socks", "index": 0,
             "kind": "ip_cidr", "action": "block", "values": []},
        ])
    with pytest.raises(ValidationError):
        EditorDocumentInput(expected_revision=1, rule_changes=[
            {"operation": "native_rule_retarget", "name": "my-socks", "index": 0,
             "action": "allow", "destination": "DIRECT", "no_resolve": "true"},
        ])


def test_complex_native_rule_document_save_preview_and_revisions(tmp_path, monkeypatch):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())

    async def exercise():
        engine = isolated_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with sessions() as db:
                saved = await modern_draft(db, "Native rule document")
                identifier = saved["id"]
                start = source()
                appended = await native_fields.append_saved_native_entries(db, identifier, 1, start)
                assert appended["revision"] == 2
                changes = [
                    {"operation": "native_rule_add", "name": "my-socks",
                     "kind": "domain_keyword", "values": ["secret-domain.example.org"],
                     "action": "block", "destination": None},
                    {"operation": "native_rule_add", "name": "my-socks",
                     "kind": "ip_cidr", "values": ["10.42.0.0/16"], "action": "allow",
                     "destination": "vpn-egress"},
                ]
                body = EditorDocumentInput(expected_revision=2, rule_changes=changes)
                preview = await preview_blazecore_editor_document(UUID(identifier), body, db, None)
                assert preview["revision"] == 2
                assert preview["routing_rules"]["listeners"][0]["rule_count"] == 3
                assert preview["routing_graph"]["inbounds"][0]["mode"] == "custom"
                for secret in ("secret-domain.example.org", "10.42.", "raw-password", "unpublished-chain-secret"):
                    assert secret not in str(preview)
                assert (await repository.saved_row(db, identifier))["revision"] == 2
                updated = await save_blazecore_editor_document(UUID(identifier), body, db, None)
                assert updated["revision"] == 3
                row = await repository.saved_row(db, identifier)
                for secret in ("secret-domain.example.org", "raw-password", "unpublished-chain-secret"):
                    assert secret not in row["encrypted_native_config"]
                native = read_modern_entries(row["encrypted_native_config"])
                assert native[0]["rules"][0]["conditions"]["domain_keyword"] == ["secret-domain.example.org"]
                assert native[0]["rules"][1]["client_chain"] == "vpn-egress"
                assert native[0]["rules"][-1] == start[0]["rules"][0]
                assert native[1] == start[1]
                exposed = await get_blazecore_native_rules(UUID(identifier), db, None)
                assert exposed["listeners"][0]["rule_count"] == 3
                assert "secret-domain" not in str(exposed)
                with pytest.raises(HTTPException) as stale:
                    await save_blazecore_editor_document(UUID(identifier), body, db, None)
                assert stale.value.status_code == 409
                undo = EditorDocumentInput(expected_revision=3, rule_changes=[
                    {"operation": "native_rule_remove", "name": "my-socks", "index": 0},
                    {"operation": "native_rule_remove", "name": "my-socks", "index": 0},
                ])
                reset = await save_blazecore_editor_document(UUID(identifier), undo, db, None)
                assert reset["revision"] == 4
                native = read_modern_entries((await repository.saved_row(db, identifier))["encrypted_native_config"])
                assert native == start
                assert not await repository.list_assignments(db, identifier)
        finally:
            await engine.dispose()

    asyncio.run(exercise())
