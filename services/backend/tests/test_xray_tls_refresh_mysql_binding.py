"""The rotation stage must keep the current MySQL binding set, not an earlier RR view."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.dialects import mysql
from sqlalchemy.dialects.mysql.mariadb import MariaDBDialect
from sqlalchemy.orm import Session

from app.xray_tls_refresh.adapters import SqlTlsRefresh
from app.xray_tls_refresh.application import XrayCertificateRefresh
from app.xray_tls_refresh.domain import Dispatch, Target

NODE = "fixture-node"
PRESET = "fixture-preset"
NOW = datetime(2026, 12, 17, tzinfo=UTC)


class SnapshotReader:
    def __init__(self, sync_session: Session, dialect=None) -> None:
        self.sync_session = sync_session
        self.dialect = dialect or mysql.dialect()
        self.statements: list[str] = []

    def get_bind(self):
        return SimpleNamespace(dialect=self.dialect)

    async def scalars(self, statement):
        sql = str(statement.compile(dialect=self.dialect))
        self.statements.append(sql)
        # A newly bound Node exists in the locking view, but not the earlier
        # consistent snapshot. This is a deterministic model, not a MySQL server.
        rows = [NODE] if "LOCK IN SHARE MODE" in sql else []
        return SimpleNamespace(all=lambda: rows)


@pytest.mark.asyncio
@pytest.mark.parametrize("dialect_factory", [mysql.dialect, MariaDBDialect])
async def test_rotation_retains_locked_current_binding_without_stale_recheck(monkeypatch, dialect_factory):
    with Session() as transaction_owner, transaction_owner.begin():
        db = SnapshotReader(transaction_owner, dialect_factory())
        store = SqlTlsRefresh(db, AsyncMock())
        target = Target(generation=4, status="running", action="deploy", configured=True, approved=True)
        monkeypatch.setattr(store, "lock_target", AsyncMock(return_value=target))
        queue = AsyncMock(return_value=True)
        monkeypatch.setattr(store, "queue", queue)
        monkeypatch.setattr(store, "retire_all", AsyncMock())
        monkeypatch.setattr(store, "mark", AsyncMock())

        result = await XrayCertificateRefresh(store).stage(PRESET, NOW)

        assert result == Dispatch(bound=1, queued=1, deferred=0)
        queue.assert_awaited_once_with(NODE, target)
        store.mark.assert_not_awaited()
        assert len(db.statements) == 1
        assert "LOCK IN SHARE MODE" in db.statements[0]


@pytest.mark.asyncio
async def test_retry_uses_unlocked_read_and_does_not_reuse_prior_transaction_binding():
    with Session() as transaction_owner:
        db = SnapshotReader(transaction_owner)
        store = SqlTlsRefresh(db, AsyncMock())
        with transaction_owner.begin():
            assert await store.bound_nodes(PRESET) == [NODE]
            assert await store.still_bound(NODE, [PRESET]) == {PRESET}
            assert len(db.statements) == 1

        # A subsequently reused adapter cannot use the committed lock snapshot.
        with transaction_owner.begin():
            assert await store.still_bound(NODE, [PRESET]) == set()

        assert len(db.statements) == 2
        assert "LOCK IN SHARE MODE" not in db.statements[1]
        assert "FOR UPDATE" not in db.statements[1]
