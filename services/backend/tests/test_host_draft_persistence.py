"""The checked Host command is the only persistence input."""

from dataclasses import replace
from unittest.mock import AsyncMock, Mock

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.base import Base
from app.host_catalog.adapters import SqlHostEditing, draft_from_input, read_host
from app.host_catalog.application import HostEditing
from app.host_catalog.domain import HostEditRejected
from app.host_catalog.ports import HostWriteEffects
from app.models.host import CreateHost


@pytest_asyncio.fixture
async def host_sessions(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'host-draft.db'}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    finally:
        await engine.dispose()


def _host(remark, tag, *, host_id=None):
    return CreateHost(id=host_id, remark=remark, inbound_tag=tag, priority=1, address={"snapshot.invalid"})


@pytest.mark.asyncio
async def test_single_writes_captured_draft_instead_of_mutated_input(host_sessions):
    checks = AsyncMock()
    effects = Mock(spec=HostWriteEffects)
    async with host_sessions() as db:
        editor = HostEditing(SqlHostEditing(db, checks), effects)
        host = _host("checked", "inbound-before")
        host.balancer_only = True
        checked = draft_from_input(host)
        host.balancer_only = False
        host.remark = "mutated request"
        host.inbound_tag = "inbound-mutation"
        host.address.add("not-persisted.invalid")
        identifier = await editor.create(checked)
        initial = await read_host(db, identifier)
        assert initial.balancer_only is True
        assert (initial.remark, initial.inbound_tag, initial.address) == (
            "checked", "inbound-before", {"snapshot.invalid"},
        )

        updated = _host("checked update", "inbound-after", host_id=identifier)
        change = draft_from_input(updated)
        updated.remark = "another mutation"
        updated.inbound_tag = None
        await editor.modify(identifier, change)

    async with host_sessions() as db:
        saved = await read_host(db, identifier)
        assert saved.balancer_only is False
        assert saved.remark == "checked update"
        assert saved.address == {"snapshot.invalid"}
        assert saved.inbound_tag == "inbound-after"
    assert [entry.args[0] for entry in checks.await_args_list] == [["inbound-before"], ["inbound-after"]]


@pytest.mark.asyncio
async def test_batch_refuses_detached_facts_without_partial_write_then_persists_exact_batch(host_sessions):
    async with host_sessions() as db:
        editor = HostEditing(SqlHostEditing(db, AsyncMock()), Mock(spec=HostWriteEffects))
        one = await editor.create(draft_from_input(_host("one", "original-one")))
        two = await editor.create(draft_from_input(_host("two", "original-two")))

        first = draft_from_input(_host("written one", "checked-one", host_id=one))
        second = draft_from_input(_host("written two", "checked-two", host_id=two))
        tampered = replace(second, inbound_tag="different-from-persistence")
        with pytest.raises(HostEditRejected, match="changed after validation"):
            await editor.modify_batch([first, tampered])
        assert not db.in_transaction()

    async with host_sessions() as db:
        assert (await read_host(db, one)).inbound_tag == "original-one"
        assert (await read_host(db, two)).inbound_tag == "original-two"
        editor = HostEditing(SqlHostEditing(db, AsyncMock()), Mock(spec=HostWriteEffects))
        await editor.modify_batch([first, second])
        assert (await read_host(db, one)).inbound_tag == "checked-one"
        assert (await read_host(db, two)).inbound_tag == "checked-two"
