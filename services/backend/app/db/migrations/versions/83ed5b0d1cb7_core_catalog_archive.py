"""Reversible catalog visibility without rewriting configurations or Node assignments."""

import sqlalchemy as sa
from alembic import op

revision = "83ed5b0d1cb7"
down_revision = "51c784d01a96"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("core_configs", "blazecore_saved_configs"):
        op.add_column(table, sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    for table in ("blazecore_saved_configs", "core_configs"):
        op.drop_column(table, "archived_at")
