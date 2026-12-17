"""Document archive decisions are checked against the exact saved config and generation."""

from unittest.mock import Mock

import pytest

from app.blazecore_apply.domain import (
    ArchiveDisposition,
    active_archive_disposition,
    owns_rollback_profile,
    profile_blocks_modern_replacement,
)


def test_unapplied_or_mismatched_profile_cannot_replace_the_previous_snapshot():
    decoder = Mock(return_value=True)
    identity = {"encrypted_native_config": "fixture-ciphertext", "revision": 8, "applied_revision": 8}
    assert active_archive_disposition(None, decoder) is ArchiveDisposition.PRESERVE
    assert active_archive_disposition({**identity, "status": "pending"}, decoder) is ArchiveDisposition.PRESERVE
    stale = {**identity, "status": "applied", "applied_revision": 7}
    assert active_archive_disposition(stale, decoder) is ArchiveDisposition.PRESERVE
    decoder.assert_not_called()
    detached = {**identity, "status": "applied", "source_config_id": None}
    assert active_archive_disposition(detached, decoder) is ArchiveDisposition.CLEAR
    decoder.assert_called_once_with("fixture-ciphertext")
    assert active_archive_disposition({**detached, "source_config_id": "expected"}, decoder) is ArchiveDisposition.REMEMBER
    decoder.return_value = False
    assert active_archive_disposition(detached, decoder) is ArchiveDisposition.PRESERVE


def test_a_previous_profile_is_not_replayed_for_another_core_or_generation():
    decoder = Mock(return_value=True)
    snapshot = {"source_config_id": "expected", "generation": 4, "encrypted_native_config": "ciphertext"}
    assert not owns_rollback_profile(None, "expected", 4, decoder)
    assert not owns_rollback_profile(snapshot, "unrelated", 4, decoder)
    assert not owns_rollback_profile(snapshot, "expected", 5, decoder)
    decoder.assert_not_called()
    assert owns_rollback_profile(snapshot, "expected", 4, decoder)
    decoder.assert_called_once_with("ciphertext")


@pytest.mark.parametrize("error", [TypeError, ValueError, KeyError])
def test_unrecognizable_existing_record_blocks_replacement_without_conversion(error):
    decoder = Mock(side_effect=error)
    assert not profile_blocks_modern_replacement(None, decoder)
    assert not profile_blocks_modern_replacement({"source_config_id": None}, decoder)
    decoder.assert_not_called()
    assert profile_blocks_modern_replacement({"source_config_id": "legacy"}, decoder)
    decoder.assert_called_once_with(None)
