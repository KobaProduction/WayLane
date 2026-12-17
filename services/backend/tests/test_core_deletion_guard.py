from unittest.mock import Mock

import pytest

from app.core_deletion.application import CoreDeletionGuard
from app.core_deletion.domain import CoreDeletionProtected, CoreDeletionSelectionIncomplete, CoreStillAssigned
from app.core_deletion.ports import CoreAssignmentReader


@pytest.mark.asyncio
async def test_empty_core_delete_selection_does_not_read_assignments():
    reader = Mock(spec=CoreAssignmentReader)

    await CoreDeletionGuard(reader).ensure_unassigned([])

    reader.has_persisted_binding.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("has_binding", [False, True])
async def test_core_delete_guard_checks_entire_selection_as_one_persisted_query(has_binding):
    reader = Mock(spec=CoreAssignmentReader)
    reader.has_persisted_binding.return_value = has_binding
    guard = CoreDeletionGuard(reader)

    if has_binding:
        with pytest.raises(CoreStillAssigned, match="assigned to an autonomous Node"):
            await guard.ensure_unassigned([7, 11])
    else:
        await guard.ensure_unassigned([7, 11])
    reader.has_persisted_binding.assert_awaited_once_with([7, 11])


@pytest.mark.asyncio
async def test_default_single_rejection_precedes_assignment_lookup():
    reader = Mock(spec=CoreAssignmentReader)
    with pytest.raises(CoreDeletionProtected, match="Cannot delete default core config"):
        await CoreDeletionGuard(reader).admit_single(1)
    reader.has_persisted_binding.assert_not_called()


@pytest.mark.asyncio
async def test_bulk_missing_then_default_rejections_precede_binding_lookup():
    reader = Mock(spec=CoreAssignmentReader)
    guard = CoreDeletionGuard(reader)
    with pytest.raises(CoreDeletionSelectionIncomplete, match="Core not found"):
        await guard.admit_bulk([1, 7, 11], [1, 7])
    with pytest.raises(CoreDeletionProtected, match="Cannot delete default core config"):
        await guard.admit_bulk([1, 7], [7, 1])
    reader.has_persisted_binding.assert_not_called()


@pytest.mark.asyncio
async def test_admitted_bulk_uses_exact_read_order_and_single_checks_binding():
    reader = Mock(spec=CoreAssignmentReader)
    reader.has_persisted_binding.return_value = False
    guard = CoreDeletionGuard(reader)
    await guard.admit_bulk([7, 11], [11, 7])
    reader.has_persisted_binding.assert_awaited_once_with([11, 7])
    reader.has_persisted_binding.reset_mock()
    await guard.admit_single(11)
    reader.has_persisted_binding.assert_awaited_once_with([11])
