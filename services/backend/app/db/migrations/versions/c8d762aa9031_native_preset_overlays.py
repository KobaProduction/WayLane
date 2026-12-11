"""Add secret-free native JSON Pointer metadata to protected Core bindings.

Revision ID: c8d762aa9031
Revises: 48f90b2e8a61
"""

import sqlalchemy as sa
from alembic import op

revision = "c8d762aa9031"
down_revision = "48f90b2e8a61"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Batch rebuild supports SQLite local development as well as PostgreSQL.
    with op.batch_alter_table("blazecore_preset_bindings") as batch:
        batch.add_column(sa.Column("insertion_mode", sa.String(12), nullable=False, server_default="append"))
        batch.add_column(sa.Column("target_pointer", sa.String(256), nullable=True))
        batch.add_column(sa.Column("target_identity", sa.String(144), nullable=True))
        batch.create_check_constraint(
            "ck_blaze_binding_target_mode",
            "(insertion_mode = 'append' AND target_pointer IS NULL AND target_identity IS NULL) OR "
            "(insertion_mode IN ('replace','merge','concat') AND target_pointer IS NOT NULL "
            "AND target_identity IS NOT NULL)",
        )


def downgrade() -> None:
    with op.batch_alter_table("blazecore_preset_bindings") as batch:
        batch.drop_constraint("ck_blaze_binding_target_mode", type_="check")
        batch.drop_column("target_identity")
        batch.drop_column("target_pointer")
        batch.drop_column("insertion_mode")
