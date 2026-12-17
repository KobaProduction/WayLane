"""Protected preset policy tests that do not import a database or crypto driver."""

import asyncio
from unittest.mock import call, create_autospec

import pytest

from app.composable_presets.application import PresetAdmin
from app.composable_presets.domain import BlockDraft, PresetConflict, StoredBlock, tls_pair_document
from app.composable_presets.ports import PresetCatalog

TLS_ID = "c57a8b26-07aa-4073-98b4-74381c8bb92d"


def block(identifier, *, engine="blazecore", kind="tls-pair", revision=6, dependencies=None):
    return StoredBlock({
        "id": identifier, "name": identifier, "engine": engine, "kind": kind, "revision": revision,
        "dependencies": dependencies or [],
    }, sealed=f"fixture-{identifier}")


def service(port):
    return PresetAdmin(port, lambda: "new-block")


def test_replace_conflicts_precede_any_document_validation_and_valid_update_uses_exact_cas():
    async def exercise():
        port = create_autospec(PresetCatalog, instance=True)
        old = block("target")
        port.get.return_value = old
        draft = BlockDraft("new", "blazecore", "tls-pair", {"fixture": "private"})
        with pytest.raises(PresetConflict, match="updated"):
            await service(port).replace("target", 5, draft)
        assert port.mock_calls == [call.lock(), call.get("target", lock=True)]
        port.reset_mock()
        port.validate.return_value = [{"kind": "tls", "id": TLS_ID}]
        port.replace.return_value = True
        port.after_write.return_value = {"id": "target", "revision": 7}
        assert await service(port).replace("target", 6, draft) == {"id": "target", "revision": 7}
        assert port.mock_calls == [
            call.lock(), call.get("target", lock=True), call.validate("target", draft),
            call.replace("target", 6, draft, port.validate.return_value), call.after_write("target"),
        ]
        port.reset_mock()
        port.replace.return_value = False
        with pytest.raises(PresetConflict, match="changed while replacing"):
            await service(port).replace("target", 6, draft)
        port.after_write.assert_not_awaited()

    asyncio.run(exercise())


def test_indirect_references_prevent_type_change_and_delete_without_writing():
    async def exercise():
        port = create_autospec(PresetCatalog, instance=True)
        port.get.return_value = block("target")
        port.list.return_value = [
            block("depends", dependencies=[{"kind": "block", "id": "target"}]),
            block("indirect", dependencies=[{"kind": "block", "id": "depends"}]),
        ]
        row = {"id": "core", "name": "safe", "revision": 2, "ignored": "private", "node": "hidden"}
        port.bound_cores.return_value = [row, row]
        draft = BlockDraft("new", "any", "other-kind", {})
        with pytest.raises(PresetConflict, match="kind or engine"):
            await service(port).replace("target", 6, draft)
        with pytest.raises(PresetConflict, match="used"):
            await service(port).remove("target", 6)
        port.validate.assert_not_awaited()
        port.replace.assert_not_awaited()
        port.remove.assert_not_awaited()
        report = await service(port).impact(kind="block", identifier="target")
        assert report["count"] == 3 and report["runtime_state"] == "not_queued"
        assert report["dependent_cores"] == [{"id": "core", "name": "safe", "revision": 2}]
        assert port.bound_cores.await_args == call({"target", "depends", "indirect"})

    asyncio.run(exercise())


def test_tls_reuses_only_an_exact_template_and_rolls_back_a_failed_creation():
    async def exercise():
        port = create_autospec(PresetCatalog, instance=True)
        port.tls_name.return_value = "   friendly  TLS name "
        candidate = block("candidate", dependencies=[{"kind": "tls", "id": TLS_ID}])
        other = block("other", engine="xray", dependencies=[{"kind": "tls", "id": TLS_ID}])
        port.list.return_value = [other, candidate]
        port.matches_template.return_value = True
        assert await service(port).ensure_tls_pair(TLS_ID) == candidate.metadata
        assert port.mock_calls == [
            call.lock(), call.tls_name(TLS_ID), call.list(), call.matches_template(candidate, tls_pair_document(TLS_ID)),
        ]
        port.reset_mock()
        port.matches_template.return_value = False
        port.validate.return_value = [{"kind": "tls", "id": TLS_ID}]
        port.insert.side_effect = ValueError("fixture collision")
        with pytest.raises(ValueError, match="fixture collision"):
            await service(port).ensure_tls_pair(TLS_ID)
        assert port.mock_calls[-1] == call.rollback()
        _, written, _ = port.insert.await_args.args
        assert written == BlockDraft("TLS · friendly TLS name · c57a8b26", "blazecore", "tls-pair", tls_pair_document(TLS_ID))
        assert not port.after_write.await_count

    asyncio.run(exercise())
