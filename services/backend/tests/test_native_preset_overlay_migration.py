"""Forward and rollback migration preserve old append bindings on TimescaleDB."""

import importlib.util
from datetime import UTC, datetime
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from tests.database import isolated_url


def test_native_preset_overlay_columns_keep_old_references(tmp_path):
    migration = Path("app/db/migrations/versions/c8d762aa9031_native_preset_overlays.py")
    spec = importlib.util.spec_from_file_location("migration_c8d762aa9031", migration)
    assert spec and spec.loader
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    assert script.revision == "c8d762aa9031" and script.down_revision == "48f90b2e8a61"

    engine = sa.create_engine(isolated_url(sync=True))
    try:
        with engine.begin() as connection:
            source = sa.MetaData()
            sa.Table("blazecore_saved_configs", source, sa.Column("id", sa.String(36), primary_key=True))
            sa.Table("composable_preset_blocks", source, sa.Column("id", sa.String(36), primary_key=True))
            bindings = sa.Table("blazecore_preset_bindings", source,
                sa.Column("config_id", sa.String(36), sa.ForeignKey("blazecore_saved_configs.id"), primary_key=True),
                sa.Column("block_id", sa.String(36), sa.ForeignKey("composable_preset_blocks.id"), primary_key=True),
                sa.Column("pinned_revision", sa.Integer),
                sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
                sa.CheckConstraint("pinned_revision IS NULL OR pinned_revision >= 1", name="ck_blaze_binding_pinned_revision"))
            source.create_all(connection)
            connection.execute(source.tables["blazecore_saved_configs"].insert().values(id="a"))
            connection.execute(source.tables["composable_preset_blocks"].insert().values(id="b"))
            connection.execute(bindings.insert().values(config_id="a", block_id="b", pinned_revision=1,
                                                        created_at=datetime.now(UTC)))
            script.op = Operations(MigrationContext.configure(connection))
            script.upgrade()
            columns = {c["name"] for c in sa.inspect(connection).get_columns("blazecore_preset_bindings")}
            assert {"insertion_mode", "target_pointer", "target_identity"} <= columns
            old = connection.execute(sa.text("SELECT insertion_mode, target_pointer, target_identity FROM blazecore_preset_bindings")).one()
            assert old == ("append", None, None)
            connection.execute(sa.text("UPDATE blazecore_preset_bindings SET insertion_mode='merge', target_pointer='/0/protocol', target_identity='listener:foo'"))
            assert connection.execute(sa.text("SELECT target_pointer FROM blazecore_preset_bindings")).scalar() == "/0/protocol"
            script.downgrade()
            assert "insertion_mode" not in {c["name"] for c in sa.inspect(connection).get_columns("blazecore_preset_bindings")}
            assert connection.execute(sa.text("SELECT pinned_revision FROM blazecore_preset_bindings")).scalar() == 1
    finally:
        engine.dispose()
