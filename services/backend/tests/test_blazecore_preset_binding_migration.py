"""Synthetic migration forward/rollback, without connecting to a deployed database."""

import importlib.util
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from tests.database import isolated_url


def test_blazecore_preset_reference_migration_on_isolated_timescale(tmp_path):
    migration = Path("app/db/migrations/versions/48f90b2e8a61_blazecore_preset_bindings.py")
    spec = importlib.util.spec_from_file_location("migration_48f90b2e8a61", migration)
    assert spec and spec.loader
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    assert script.revision == "48f90b2e8a61"
    assert script.down_revision == "5c81ae320d19"

    engine = sa.create_engine(isolated_url(sync=True))
    try:
        with engine.begin() as connection:
            schema = sa.MetaData()
            sa.Table("blazecore_saved_configs", schema, sa.Column("id", sa.String(36), primary_key=True))
            sa.Table("composable_preset_blocks", schema, sa.Column("id", sa.String(36), primary_key=True))
            schema.create_all(connection)
            script.op = Operations(MigrationContext.configure(connection))
            script.upgrade()
            tables = sa.inspect(connection).get_table_names()
            assert "blazecore_preset_bindings" in tables
            assert {col["name"] for col in sa.inspect(connection).get_columns("blazecore_preset_bindings")} == {
                "config_id", "block_id", "pinned_revision", "created_at",
            }
            indexes = {idx["name"] for idx in sa.inspect(connection).get_indexes("blazecore_preset_bindings")}
            assert "ix_blazecore_preset_bindings_block_id" in indexes
            script.downgrade()
            assert "blazecore_preset_bindings" not in sa.inspect(connection).get_table_names()
    finally:
        engine.dispose()
