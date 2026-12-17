from unittest.mock import AsyncMock, call

import pytest

from app.core_mutation.adapters.command import CoreOperation
from app.host_catalog import adapters as host_adapter
from app.host_catalog.domain import HostChange
from app.operator_context.adapters import OperatorType


@pytest.mark.asyncio
async def test_core_and_host_batch_refresh_use_same_inventory_and_delivery(monkeypatch):
    db = object()
    rows = [object(), object()]
    read_hosts = AsyncMock(return_value=rows)
    refresh = AsyncMock()
    monkeypatch.setattr(host_adapter, "get_hosts", read_hosts)
    monkeypatch.setattr(host_adapter.host_manager, "add_hosts", refresh)

    await CoreOperation(OperatorType.API)._refresh_hosts_from_db(db)

    def lookup(_host_id):
        pytest.fail("full refresh must not use a targeted lookup")

    effects = host_adapter.RuntimeHostWrites(db, "tester", lookup)
    await effects.refresh_cache(HostChange.BATCH_MODIFIED, [])

    assert read_hosts.await_args_list == [call(db=db), call(db=db)]
    assert refresh.await_args_list == [call(db, rows), call(db, rows)]
