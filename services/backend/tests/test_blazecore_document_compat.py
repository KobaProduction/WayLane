"""Retain the dual-Core draft's nested v1 rule round-trip across the canonical codec."""

import pytest

from app.core_catalog_fields.domain.codec import import_document, project_record, source_record
from app.core_configs_catalog.domain.routing_rules import change_native_routing_rule


def test_nested_v1_predicates_survive_an_inline_rule_edit():
    document = {
        "version": 1,
        "inbounds": {"edge": {"protocol": {"type": "socks"}, "listen": "127.0.0.1:12345", "routing": "edge"}},
        "routing": {"edge": {"rules": [], "default": {"type": "route", "target": "direct"}}},
    }
    source = import_document(document)
    assert source_record(source)["document"] == document
    updated = change_native_routing_rule(
        source, operation="native_rule_add", name="edge", action="block", kind="all",
        values=['[{"domain":["example.org"]},{"not":{"ip_cidr":["10.0.0.0/8"]}}]'],
    )
    record = source_record(updated)
    assert project_record(record) == updated
    assert record["document"]["routing"]["edge"]["rules"][0]["match"]["all"][1]["not"]
    assert source_record(source)["document"] == document


@pytest.mark.parametrize("placeholder", [{"$waylane_protected": "stale"}, "REPLACE_WITH_VALUE"])
def test_import_rejects_protected_editor_placeholders(placeholder):
    with pytest.raises(ValueError):
        import_document({"version": 1, "settings": {"key": placeholder}})
