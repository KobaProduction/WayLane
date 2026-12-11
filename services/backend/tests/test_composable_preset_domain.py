"""Whole-node substitution, composition order, dependency impact and security gates."""

import json
from uuid import UUID

import pytest

from app.composable_presets.domain import (
    CompositionError,
    affected_blocks,
    compose_document,
    dependency_keys,
    inspect_document,
    parse_reference,
)

TLS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
USER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
PROXIES = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
SERVER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
BAD = "ffffffff-ffff-4fff-8fff-ffffffffffff"


def fetcher(ref):
    sources = {
        ("tls", TLS): ({"certificate": "synthetic-cert", "private_key": "synthetic-private"}, 3),
        ("block", USER): ({"user": "proxy-user-a", "pass": "synthetic-proxy-secret"}, 2),
        ("block", PROXIES): ({"accounts": [f"%preset:block:{USER}%"]}, 6),
        ("block", SERVER): ({"$merge": [
            {"network": "tcp", "tls": f"%preset:tls:{TLS}%"},
            f"%preset:block:{PROXIES}%",
            {"network": "xhttp"},
        ]}, 4),
    }
    if ref.resource() not in sources:
        raise CompositionError("Preset dependency does not exist")
    return sources[ref.resource()]


def test_nested_blocks_and_tls_substitute_entire_json_values_without_copying_secrets():
    source = {"config": f"%preset:block:{SERVER}%"}
    resolved = compose_document(source, fetcher)
    assert resolved == {"config": {
        "network": "xhttp",
        "tls": {"certificate": "synthetic-cert", "private_key": "synthetic-private"},
        "accounts": [{"user": "proxy-user-a", "pass": "synthetic-proxy-secret"}],
    }}
    assert source == {"config": f"%preset:block:{SERVER}%"}
    assert "synthetic-private" not in json.dumps(source)
    assert json.loads(json.dumps(source)) == source


def test_list_composition_can_concatenate_proxy_accounts():
    candidate = {"accounts": {"$concat": [[{"user": "builtin", "pass": "synthetic-a"}],
                                                [f"%preset:block:{USER}%"]]}}
    assert compose_document(candidate, fetcher)["accounts"] == [
        {"user": "builtin", "pass": "synthetic-a"},
        {"user": "proxy-user-a", "pass": "synthetic-proxy-secret"},
    ]


def test_reference_parser_rejects_embedded_tokens_and_malformed_uuid():
    ref = parse_reference(f"%preset:tls:{TLS}@3:private_key%")
    assert ref and ref.kind == "tls" and ref.field == ("private_key",) and ref.revision == 3
    assert ref.identifier == str(UUID(TLS))
    for invalid in [
        f"prefix %preset:tls:{TLS}%", f"%preset:tls:{TLS}% trailing",
        "%preset:tls:bad-uuid%", "%preset:arbitrary:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa%",
        f"%preset:tls:{TLS}@0%", f"%{{preset:tls:{TLS}}}",
    ]:
        with pytest.raises(CompositionError):
            parse_reference(invalid)


def test_pinned_revision_must_match_and_missing_deps_are_rejected():
    assert compose_document(f"%preset:tls:{TLS}@3:private_key%", fetcher) == "synthetic-private"
    with pytest.raises(CompositionError, match="revision"):
        compose_document(f"%preset:tls:{TLS}@2%", fetcher)
    with pytest.raises(CompositionError, match="not exist"):
        compose_document(f"%preset:block:{BAD}%", fetcher)
    with pytest.raises(CompositionError, match="field"):
        compose_document(f"%preset:tls:{TLS}:unknown%", fetcher)


def test_cycles_cannot_escape_through_merge_or_arrays():
    a, b = BAD, USER
    def fetch(ref):
        if ref.identifier == a:
            return {"$merge": [{"x": f"%preset:block:{b}%"}]}, 1
        return [f"%preset:block:{a}%"], 1
    with pytest.raises(CompositionError, match="Cyclic"):
        compose_document(f"%preset:block:{a}%", fetch)


def test_merge_and_concat_are_not_implicitly_interchangeable():
    with pytest.raises(CompositionError, match="Merge operands"):
        compose_document({"$merge": [[1, 2]]}, fetcher)
    with pytest.raises(CompositionError, match="Concat operands"):
        compose_document({"$concat": [{"wrong": "type"}]}, fetcher)
    for invalid in ({"$merge": []}, {"$concat": []}, {"$merge": [1], "port": 3}):
        with pytest.raises(CompositionError):
            inspect_document(invalid)


def test_dependencies_are_transitive_and_only_metadata_is_returned():
    rows = [
        {"id": USER, "name": "Credentials", "revision": 2, "engine": "any", "dependencies": []},
        {"id": PROXIES, "name": "Proxy clients", "revision": 6, "engine": "xray",
         "dependencies": [{"kind": "block", "id": USER}]},
        {"id": SERVER, "name": "Ingress", "revision": 4, "engine": "blazecore",
         "dependencies": [{"kind": "block", "id": PROXIES}, {"kind": "tls", "id": TLS}]},
    ]
    assert dependency_keys({"tls": f"%preset:tls:{TLS}%", "x": f"%preset:block:{PROXIES}%"}) == [
        {"kind": "block", "id": PROXIES}, {"kind": "tls", "id": TLS},
    ]
    tls_affected = affected_blocks(rows, kind="tls", identifier=TLS)
    assert [row["id"] for row in tls_affected] == [SERVER]
    credential_affected = affected_blocks(rows, kind="block", identifier=USER)
    assert {row["id"] for row in credential_affected} == {PROXIES, SERVER}
    assert "synthetic-private" not in json.dumps(tls_affected)


def test_document_bounding_rejects_oversized_and_deeply_nested():
    with pytest.raises(CompositionError, match="size"):
        inspect_document("a" * 101_000)
    value = 1
    for _ in range(15):
        value = [value]
    with pytest.raises(CompositionError, match="limit"):
        inspect_document(value)
