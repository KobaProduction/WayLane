"""Shared test-only migration graph and synthetic receipts for recovery rehearsals."""

import shutil
from importlib import import_module

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from cryptography.fernet import Fernet
from sqlalchemy import text

rollback = import_module("scripts.check_rollback_schema")
MIGRATIONS = rollback.MIGRATIONS
require_same_schema = rollback.require_same_schema

BEFORE_MCP = "e4ab9fc21d76"
CONFIG_ID = "00000000-0000-4000-8000-000000000221"


def before_mcp_bundle(target):
    shutil.copytree(MIGRATIONS, target, ignore=shutil.ignore_patterns("versions", "__pycache__"))
    versions = target / "versions"
    versions.mkdir()
    for migration in ScriptDirectory(str(MIGRATIONS)).walk_revisions(head=BEFORE_MCP):
        shutil.copy2(migration.path, versions)
    return target


def upgrade_head(connection, bundle):
    # The migration phase of start.sh uses this explicit test connection.
    # The nonsecret placeholder disallows fallback to an app or migration DSN.
    # Avoid applying alembic.ini's process-wide logging configuration inside
    # pytest: it disables unrelated application loggers and capture handlers.
    config = Config()
    config.set_main_option("sqlalchemy.url", connection.dialect.name + "://")
    config.set_main_option("script_location", bundle.as_posix().replace("%", "%%"))
    config.attributes["connection"] = connection
    command.upgrade(config, "head")


def seed_saved_config(connection):
    ciphertext = Fernet(Fernet.generate_key()).encrypt(b'{"fixture":"retained through recovery"}').decode("ascii")
    connection.execute(
        text("""
            INSERT INTO blazecore_saved_configs
                (id, name, revision, encrypted_native_config, native_summary, created_at, updated_at)
            VALUES (:config_id, 'Synthetic rollback fixture', 3, :ciphertext, '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        """),
        {"config_id": CONFIG_ID, "ciphertext": ciphertext},
    )


def seed_proposal_receipts(connection):
    connection.execute(
        text("""
            INSERT INTO management_mcp_proposals
                (proposal_id, actor, config_id, revision, before_mode, before_seconds, after_mode, after_seconds,
                 fingerprint, expires, state, operator, decided_at, applied_revision)
            VALUES (:proposal_id, 'fixture-actor', :config_id, 2, 'default', 5, 'explicit', 7,
                    :fingerprint, 1900000000, :state, :operator, :decided_at, :applied_revision)
        """),
        [
            {
                "proposal_id": "00000000-0000-4000-8000-00000000022" + suffix,
                "fingerprint": digest * 64, "config_id": CONFIG_ID, "state": state,
                "operator": operator, "decided_at": decided_at, "applied_revision": applied_revision,
            }
            for suffix, digest, state, operator, decided_at, applied_revision in (
                ("2", "a", "pending", None, None, None),
                ("3", "b", "applied", "fixture-op", 1800000000, 3),
            )
        ],
    )
