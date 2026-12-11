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
