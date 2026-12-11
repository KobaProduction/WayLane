"""Persist protected BlazeCore source-reference bindings, not expanded secrets.

Revision ID: 48f90b2e8a61
Revises: 5c81ae320d19
"""

import sqlalchemy as sa
from alembic import op

revision = "48f90b2e8a61"
down_revision = "5c81ae320d19"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "blazecore_preset_bindings",
        sa.Column("config_id", sa.String(36), sa.ForeignKey("blazecore_saved_configs.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("block_id", sa.String(36), sa.ForeignKey("composable_preset_blocks.id", ondelete="RESTRICT"), primary_key=True),
        sa.Column("pinned_revision", sa.Integer, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("pinned_revision IS NULL OR pinned_revision >= 1", name="ck_blaze_binding_pinned_revision"),
    )
    op.create_index("ix_blazecore_preset_bindings_block_id", "blazecore_preset_bindings", ["block_id"])


def downgrade() -> None:
    op.drop_index("ix_blazecore_preset_bindings_block_id", table_name="blazecore_preset_bindings")
    op.drop_table("blazecore_preset_bindings")
