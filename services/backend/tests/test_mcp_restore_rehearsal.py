"""Rehearse the MCP schema boundary with backups of synthetic local SQLite data."""

import shutil
import sqlite3
from contextlib import closing
from importlib import import_module

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.util import CommandError
from cryptography.fernet import Fernet
from sqlalchemy import create_engine
from sqlalchemy.engine import URL

rollback = import_module("scripts.check_rollback_schema")
MIGRATIONS = rollback.MIGRATIONS
require_same_schema = rollback.require_same_schema

BEFORE_MCP = "e4ab9fc21d76"
CONFIG_ID = "00000000-0000-4000-8000-000000000221"
CANARIES = {
    "schema": "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name",
    "revision": "SELECT version_num FROM alembic_version",
    "saved_config": "SELECT * FROM blazecore_saved_configs WHERE id = '" + CONFIG_ID + "'",
    "proposals": "SELECT * FROM management_mcp_proposals ORDER BY proposal_id",
}


def _before_mcp_bundle(target):
    shutil.copytree(MIGRATIONS, target, ignore=shutil.ignore_patterns("versions", "__pycache__"))
    versions = target / "versions"
    versions.mkdir()
    for migration in ScriptDirectory(str(MIGRATIONS)).walk_revisions(head=BEFORE_MCP):
        shutil.copy2(migration.path, versions)
    return target


def _startup_migrations(database, bundle):
    # The migration phase of start.sh, with a connection created here rather
    # than any app/deployment DSN, config file dotenv or network service.
    url = URL.create("sqlite", database=str(database))
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", "sqlite://")
    config.set_main_option("script_location", bundle.as_posix())
    engine = create_engine(url)
    try:
        with engine.connect() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
            connection.commit()
    finally:
        engine.dispose()


def _backup(source, target):
    assert source.is_file() and not target.exists() and source.parent == target.parent
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as original, closing(sqlite3.connect(target)) as backup:
        original.backup(backup)


def _seed_saved_config(database):
    ciphertext = Fernet(Fernet.generate_key()).encrypt(b'{"fixture":"retained through recovery"}').decode("ascii")
    with closing(sqlite3.connect(database)) as conn, conn:
        conn.execute(
            """
            INSERT INTO blazecore_saved_configs
                (id, name, revision, encrypted_native_config, native_summary, created_at, updated_at)
            VALUES (?, 'Synthetic rollback fixture', 3, ?, '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            """,
            (CONFIG_ID, ciphertext),
        )


def _seed_proposal_receipts(database):
    with closing(sqlite3.connect(database)) as conn, conn:
        conn.executemany(
            """
            INSERT INTO management_mcp_proposals
                (proposal_id, actor, config_id, revision, before_mode, before_seconds, after_mode, after_seconds,
                 fingerprint, expires, state, operator, decided_at, applied_revision)
            VALUES (?, 'fixture-actor', ?, 2, 'default', 5, 'explicit', 7, ?, 1900000000, ?, ?, ?, ?)
            """,
            [
                ("00000000-0000-4000-8000-000000000222", CONFIG_ID, "a" * 64, "pending", None, None, None),
                ("00000000-0000-4000-8000-000000000223", CONFIG_ID, "b" * 64, "applied", "fixture-op", 1800000000, 3),
            ],
        )


def _read_canaries(database, *, mcp):
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        return {
            name: conn.execute(query).fetchall()
            for name, query in CANARIES.items()
            if mcp or name != "proposals"
        }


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


def test_restored_mcp_database_rejects_old_bundle_without_losing_receipts(tmp_path):
    old_bundle = _before_mcp_bundle(tmp_path / "before-mcp")
    database = tmp_path / "synthetic.sqlite"
    pre_mcp = tmp_path / "pre-mcp-backup.sqlite"
    restored = tmp_path / "restored-post-mcp.sqlite"
    _startup_migrations(database, old_bundle)
    _seed_saved_config(database)
    _backup(database, pre_mcp)
    before_upgrade = _read_canaries(pre_mcp, mcp=False)
    assert before_upgrade["revision"] == [(BEFORE_MCP,)]
    assert require_same_schema(BEFORE_MCP, old_bundle) == BEFORE_MCP
    _startup_migrations(pre_mcp, old_bundle)
    assert _read_canaries(pre_mcp, mcp=False) == before_upgrade
    _startup_migrations(database, MIGRATIONS)
    assert _read_canaries(database, mcp=True)["saved_config"] == before_upgrade["saved_config"]
    _seed_proposal_receipts(database)
    _backup(database, restored)
    _rehearse_restored_mcp(database, restored, old_bundle)
