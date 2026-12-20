"""Re-read the deployed configuration with a locking read on repeatable-read engines."""

from unittest.mock import AsyncMock

import pytest
from sqlalchemy.dialects import mysql
from sqlalchemy.dialects.mysql.mariadb import MariaDBDialect

from app.xray_tls_refresh.adapters import SqlTlsRefresh
from tests.tls_config_fixture import tls_config


@pytest.mark.asyncio
@pytest.mark.parametrize("dialect", [mysql.dialect(), MariaDBDialect()])
async def test_refresh_rechecks_current_references_with_lock(dialect):
    db = AsyncMock()
    db.scalar.return_value = tls_config("new")
    store = SqlTlsRefresh(db, AsyncMock())
    assert await store.still_bound("node", ["old", "new"]) == {"new"}
    sql = str(db.scalar.await_args.args[0].compile(dialect=dialect))
    assert "node_agent_xray_desired.config" in sql and sql.endswith("FOR UPDATE")


@pytest.mark.asyncio
@pytest.mark.parametrize("dialect", [mysql.dialect(), MariaDBDialect()])
async def test_rotation_discovery_uses_current_rows(dialect):
    from unittest.mock import Mock

    db = Mock()
    db.get_bind.return_value.dialect = dialect
    db.execute = AsyncMock(return_value=[("node", tls_config("new"))])
    assert await SqlTlsRefresh(db, AsyncMock()).bound_nodes("new") == ["node"]
    assert str(db.execute.await_args.args[0].compile(dialect=dialect)).endswith("FOR UPDATE")
