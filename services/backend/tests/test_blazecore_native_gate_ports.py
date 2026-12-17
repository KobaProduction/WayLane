"""Node editor CAS and checked-plan order without loading any protected codec or Node."""

import asyncio
from dataclasses import replace
from unittest.mock import call, create_autospec

import pytest

from app.blazecore_native_gate.application import NativeProfileEdit
from app.blazecore_native_gate.domain import Compiled, Conflict, Current, Edit, InvalidDocument, Replacement
from app.blazecore_native_gate.ports import NativeEditor

RAW = Edit("node", 2, 4, [{"name": "listener", "address": "127.0.0.1:1234"}], [])
CHECKED = replace(RAW, source_config="saved", source_revision=9, operation_id="checked")
SUMMARY = {"listener_count": 1, "names": ["listener"], "ports": [1234]}


def fixture():
    editor = create_autospec(NativeEditor, instance=True)
    editor.lock_running.return_value = True
    editor.capabilities.return_value = ["document", "native"]
    editor.lock_profile.return_value = Current(4, None)
    editor.has_document.return_value = False
    editor.compile.return_value = Compiled(["listener"], "encrypted")
    editor.compile_publications.return_value = "encrypted-publication-fixture"
    editor.consume.return_value = 10
    return editor, NativeProfileEdit(editor, 100, "document", "native")


def test_checked_native_compile_consumes_exact_locked_revision_and_commits_after_invalidation():
    async def run():
        editor, service = fixture()
        result = await service.run(CHECKED)
        assert result == {"generation": 2, "revision": 5, "status": "pending", "native_summary": SUMMARY}
        assert editor.mock_calls == [
            call.lock_running("node", 2), call.capabilities("node"), call.lock_profile("node"),
            call.reject_queued("node", 2), call.compile(CHECKED), call.consume(CHECKED, 4),
            call.compile_publications(CHECKED),
            call.save(CHECKED, Replacement(5, 10, SUMMARY, "encrypted", "encrypted-publication-fixture"), exists=True),
            call.invalidate_billing("node"), call.commit(),
        ]

    asyncio.run(run())


def test_unchecked_edit_cannot_overwrite_document_or_consume_proof():
    async def run():
        editor, service = fixture()
        editor.has_document.return_value = True
        with pytest.raises(Conflict, match="requires a checked"):
            await service.run(RAW)
        editor.compile.assert_not_called()
        editor.consume.assert_not_awaited()
        editor.save.assert_not_awaited()
        editor.commit.assert_not_awaited()

    asyncio.run(run())


@pytest.mark.parametrize(("state", "assertion"), [
    ("stale", "Reload the current"),
    ("quarantined", "Reconcile the current runtime"),
    ("capability", "editor format"),
    ("unavailable", "Running managed"),
    ("incomplete", "plan is incomplete"),
])
def test_preconditions_do_not_touch_compiler_or_persistence(state, assertion):
    async def run():
        editor, service = fixture()
        edit = CHECKED
        if state == "stale":
            editor.lock_profile.return_value = Current(5, None)
        elif state == "quarantined":
            editor.lock_profile.return_value = Current(4, "profile_uncertain")
        elif state == "capability":
            editor.capabilities.return_value = ["native"]
        elif state == "unavailable":
            editor.lock_running.return_value = False
        else:
            edit = replace(CHECKED, source_config=None)
        with pytest.raises(Conflict, match=assertion):
            await service.run(edit)
        if state in {"quarantined", "incomplete"}:
            editor.reject_queued.assert_awaited_once_with("node", 2)
        else:
            editor.reject_queued.assert_not_awaited()
        editor.compile.assert_not_called()
        editor.save.assert_not_awaited()
        editor.commit.assert_not_awaited()

    asyncio.run(run())


@pytest.mark.parametrize("stage", ["compile", "consume", "compile_publications"])
def test_failed_protected_stage_never_leaks_private_validator_value_or_commits(stage):
    async def run():
        editor, service = fixture()
        getattr(editor, stage).side_effect = ValueError("private fixture")
        with pytest.raises(InvalidDocument, match="Invalid or unavailable") as failure:
            await service.run(CHECKED)
        assert "private fixture" not in str(failure.value)
        editor.save.assert_not_awaited()
        editor.invalidate_billing.assert_not_awaited()
        editor.commit.assert_not_awaited()

    asyncio.run(run())
