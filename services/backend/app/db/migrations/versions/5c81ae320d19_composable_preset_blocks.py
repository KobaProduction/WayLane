"""Add encrypted composable preset blocks without changing legacy Core/TLS presets.

Revision ID: 5c81ae320d19
Revises: 71e63d5b9c10
"""

import sqlalchemy as sa
from alembic import op

revision = "5c81ae320d19"
down_revision = "71e63d5b9c10"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "composable_preset_blocks",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("kind", sa.String(64), nullable=False),
        sa.Column("engine", sa.String(24), nullable=False),
        sa.Column("schema_version", sa.Integer, nullable=False, server_default="1"),
        sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("encrypted_document", sa.Text(), nullable=False),
        sa.Column("dependencies", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("engine", "name", name="uq_composable_blocks_engine_name"),
    )
    op.create_index("ix_composable_preset_blocks_kind", "composable_preset_blocks", ["kind"])


def downgrade() -> None:
    op.drop_index("ix_composable_preset_blocks_kind", table_name="composable_preset_blocks")
    op.drop_table("composable_preset_blocks")
