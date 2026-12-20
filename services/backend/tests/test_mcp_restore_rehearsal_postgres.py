"""Reopen synthetic database clones on the disposable direct PostgreSQL service."""

from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from uuid import uuid4

import pytest
from alembic.util import CommandError
from sqlalchemy import text
from sqlalchemy.engine import URL
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool

from tests.support.mcp_restore import (
    BEFORE_MCP,
    CONFIG_ID,
    MIGRATIONS,
    before_mcp_bundle,
    require_same_schema,
    seed_proposal_receipts,
    seed_saved_config,
    upgrade_head,
)

pytestmark = [pytest.mark.postgres, pytest.mark.asyncio]


@dataclass(slots=True)
class _FixtureClones:
    control: AsyncConnection
    url: URL
    databases: list[str] = field(default_factory=list)

    async def create(self, source: str | None = None) -> str:
        # Never accept a real database as the source, even on loopback.
        if source is not None and source not in self.databases:
            raise ValueError("Clone source must be a database allocated by this fixture")
        name = f"waylane_restore_{uuid4().hex}"
        quote = self.control.dialect.identifier_preparer.quote_identifier
        await self.control.exec_driver_sql(f"CREATE DATABASE {quote(name)} TEMPLATE {quote(source or 'template0')}")
        self.databases.append(name)
        return name

    @asynccontextmanager
    async def connect(self, name):
        if name not in self.databases:
            raise ValueError("Database was not allocated by this fixture")
        engine = create_async_engine(self.url.set(database=name), poolclass=NullPool)
        try:
            async with engine.connect() as connection:
                yield connection
        finally:
            await engine.dispose()

    async def close(self):
        quote = self.control.dialect.identifier_preparer.quote_identifier
        for name in reversed(self.databases):
            # No FORCE and no DROP on a name that this fixture did not create.
            await self.control.exec_driver_sql(f"DROP DATABASE {quote(name)}")


@asynccontextmanager
async def _clone_cluster(url: URL):
    # Open and close asyncpg on the same event loop that runs the rehearsal.
    if not url.password:
        pytest.fail("The disposable PostgreSQL fixture requires explicit local credentials")
    engine = create_async_engine(
        url, poolclass=NullPool, isolation_level="AUTOCOMMIT",
        connect_args={"server_settings": {"statement_timeout": "60000", "lock_timeout": "5000"}},
    )
    try:
        async with engine.connect() as connection:
            role_and_db = await connection.execute(text("SELECT current_user, current_database()"))
            assert role_and_db.one() == ("waylane_ci", "waylane_ci")
            cluster = _FixtureClones(connection, url)
            try:
                yield cluster
            finally:
                await cluster.close()
    finally:
        await engine.dispose()


async def _apply(clones, database, operation, *args):
    async with clones.connect(database) as connection:
        await connection.run_sync(operation, *args)
        await connection.commit()


async def _read_receipts(clones, database, *, mcp):
    async with clones.connect(database) as connection:
        await connection.execute(text("SET TRANSACTION READ ONLY"))
        revision = (await connection.execute(text("SELECT version_num FROM alembic_version"))).scalar_one()
        config = (await connection.execute(
            text("SELECT * FROM blazecore_saved_configs WHERE id = :id"), {"id": CONFIG_ID},
        )).mappings().one()
        proposals = ()
        if mcp:
            examined = await connection.execute(text("SELECT * FROM management_mcp_proposals ORDER BY proposal_id"))
            proposals = tuple(examined.mappings())
        schema = (await connection.execute(text("""
            SELECT table_name, ordinal_position, column_name, udt_name, is_nullable, column_default
            FROM information_schema.columns WHERE table_schema = 'public'
            ORDER BY table_name, ordinal_position
        """))).all()
        indexes = (await connection.execute(text("""
            SELECT tablename, indexname, indexdef FROM pg_indexes
            WHERE schemaname = 'public' ORDER BY tablename, indexname
        """))).all()
        return revision, config, proposals, schema, indexes


async def _prepare_pre_mcp(clones, old_bundle):
    source = await clones.create()
    await _apply(clones, source, upgrade_head, old_bundle)
    await _apply(clones, source, seed_saved_config)
    expected = await _read_receipts(clones, source, mcp=False)
    assert expected[0] == BEFORE_MCP
    restored = await clones.create(source)
    await _apply(clones, restored, upgrade_head, old_bundle)
    assert await _read_receipts(clones, restored, mcp=False) == expected
    return source, expected[1]


async def test_postgres_clone_rejects_an_old_bundle_and_retains_mcp_receipts(postgres_disposable_url, tmp_path):
    async with _clone_cluster(postgres_disposable_url) as clones:
        await _exercise_restore(clones, tmp_path)


async def _exercise_restore(clone_cluster, tmp_path):
    with pytest.raises(ValueError, match="allocated by this fixture"):
        await clone_cluster.create("waylane_ci")
    old_bundle = before_mcp_bundle(tmp_path / "before-mcp")
    source, saved_before_mcp = await _prepare_pre_mcp(clone_cluster, old_bundle)
    await _apply(clone_cluster, source, upgrade_head, MIGRATIONS)
    await _apply(clone_cluster, source, seed_proposal_receipts)
    expected = await _read_receipts(clone_cluster, source, mcp=True)
    revision, saved, proposals, *_ = expected
    assert saved == {**saved_before_mcp, "archived_at": None, "show_in_hosts": False}
    assert {row["state"] for row in proposals} == {"pending", "applied"}
    restored = await clone_cluster.create(source)
    assert require_same_schema(revision) == revision
    with pytest.raises(ValueError, match="app-only rollback blocked"):
        require_same_schema(revision, old_bundle)
    with pytest.raises(CommandError, match="Can't locate revision"):
        await _apply(clone_cluster, restored, upgrade_head, old_bundle)
    assert await _read_receipts(clone_cluster, restored, mcp=True) == expected
    await _apply(clone_cluster, restored, upgrade_head, MIGRATIONS)
    assert await _read_receipts(clone_cluster, restored, mcp=True) == expected
    assert await _read_receipts(clone_cluster, source, mcp=True) == expected
