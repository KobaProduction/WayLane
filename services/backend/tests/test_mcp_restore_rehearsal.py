"""Rehearse the MCP schema boundary with backups of synthetic local SQLite data."""

import logging
import sqlite3
from contextlib import closing

import pytest
from alembic.util import CommandError
from sqlalchemy import create_engine
from sqlalchemy.engine import URL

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

CANARIES = {
    "schema": "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
    "revision": "SELECT version_num FROM alembic_version",
    "proposals": "SELECT * FROM management_mcp_proposals ORDER BY proposal_id",
}


def _startup_migrations(database, bundle):
    _with_sqlite(database, upgrade_head, bundle)


def _with_sqlite(database, operation, *args):
    engine = create_engine(URL.create("sqlite", database=str(database)))
    try:
        with engine.connect() as connection:
            operation(connection, *args)
            connection.commit()
    finally:
        engine.dispose()


def _backup(source, target):
    assert source.is_file() and not target.exists() and source.parent == target.parent
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as original, closing(sqlite3.connect(target)) as backup:
        original.backup(backup)


def _read_canaries(database, *, mcp):
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        results = {
            name: conn.execute(query).fetchall()
            for name, query in CANARIES.items()
            if mcp or name != "proposals"
        }
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT * FROM blazecore_saved_configs WHERE id = ?", (CONFIG_ID,))
        return {**results, "saved_config": [dict(row) for row in rows]}


def _rehearse_restored_mcp(original, restored, old_bundle):
    before_boot = _read_canaries(original, mcp=True)
    [(revision,)] = before_boot["revision"]
    assert len(before_boot["proposals"]) == 2
    assert len(before_boot["saved_config"]) == 1
    assert require_same_schema(revision) == revision
    with pytest.raises(ValueError, match="app-only rollback blocked"):
        require_same_schema(revision, old_bundle)
    with pytest.raises(CommandError, match="Can't locate revision"):
        _startup_migrations(restored, old_bundle)
    assert _read_canaries(restored, mcp=True) == before_boot
    _startup_migrations(restored, MIGRATIONS)
    assert _read_canaries(restored, mcp=True) == before_boot
    assert _read_canaries(original, mcp=True) == before_boot


def test_restored_mcp_database_rejects_old_bundle_without_losing_receipts(tmp_path, caplog):
    old_bundle = before_mcp_bundle(tmp_path / "before-mcp")
    database = tmp_path / "synthetic.sqlite"
    pre_mcp = tmp_path / "pre-mcp-backup.sqlite"
    restored = tmp_path / "restored-post-mcp.sqlite"
    _startup_migrations(database, old_bundle)
    logging.getLogger("app.scheduler_shutdown").warning("fixture logging survives migration setup")
    assert "fixture logging survives migration setup" in caplog.text
    _with_sqlite(database, seed_saved_config)
    _backup(database, pre_mcp)
    before_upgrade = _read_canaries(pre_mcp, mcp=False)
    assert before_upgrade["revision"] == [(BEFORE_MCP,)]
    assert require_same_schema(BEFORE_MCP, old_bundle) == BEFORE_MCP
    _startup_migrations(pre_mcp, old_bundle)
    assert _read_canaries(pre_mcp, mcp=False) == before_upgrade
    _startup_migrations(database, MIGRATIONS)
    [original] = before_upgrade["saved_config"]
    assert _read_canaries(database, mcp=True)["saved_config"] == [{**original, "archived_at": None, "show_in_hosts": False}]
    _with_sqlite(database, seed_proposal_receipts)
    _backup(database, restored)
    _rehearse_restored_mcp(database, restored, old_bundle)
