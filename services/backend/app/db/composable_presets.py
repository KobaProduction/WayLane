"""Encrypted reusable block templates. Existing Xray/TLS preset registries stay intact."""

import sqlalchemy as sa

from app.db.base import Base

composable_preset_blocks = sa.Table(
    "composable_preset_blocks", Base.metadata,
    sa.Column("id", sa.String(36), primary_key=True),
    sa.Column("name", sa.String(120), nullable=False),
    sa.Column("kind", sa.String(64), nullable=False),
    sa.Column("engine", sa.String(24), nullable=False),
    sa.Column("schema_version", sa.Integer, nullable=False, server_default="1"),
    sa.Column("revision", sa.Integer, nullable=False, server_default="1"),
    sa.Column("encrypted_document", sa.Text, nullable=False),
    sa.Column("dependencies", sa.JSON, nullable=False),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    sa.UniqueConstraint("engine", "name", name="uq_composable_blocks_engine_name"),
)
sa.Index("ix_composable_preset_blocks_kind", composable_preset_blocks.c.kind)

# Engine-aware references: only block IDs/revisions, never resolved credentials.
# Runtime expands these on explicit saved-Core assignment, not during editing.
blazecore_preset_bindings = sa.Table(
    "blazecore_preset_bindings", Base.metadata,
    sa.Column("config_id", sa.String(36), sa.ForeignKey("blazecore_saved_configs.id", ondelete="CASCADE"), primary_key=True),
    sa.Column("block_id", sa.String(36), sa.ForeignKey("composable_preset_blocks.id", ondelete="RESTRICT"), primary_key=True),
    sa.Column("pinned_revision", sa.Integer, nullable=True),
    sa.Column("insertion_mode", sa.String(12), nullable=False, server_default="append"),
    sa.Column("target_pointer", sa.String(256), nullable=True),
    sa.Column("target_identity", sa.String(144), nullable=True),
    sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    sa.CheckConstraint("pinned_revision IS NULL OR pinned_revision >= 1", name="ck_blaze_binding_pinned_revision"),
    sa.CheckConstraint("(insertion_mode = 'append' AND target_pointer IS NULL AND target_identity IS NULL) OR "
                       "(insertion_mode IN ('replace','merge','concat') AND target_pointer IS NOT NULL "
                       "AND target_identity IS NOT NULL)",
                       name="ck_blaze_binding_target_mode"),
)
sa.Index("ix_blazecore_preset_bindings_block_id", blazecore_preset_bindings.c.block_id)
