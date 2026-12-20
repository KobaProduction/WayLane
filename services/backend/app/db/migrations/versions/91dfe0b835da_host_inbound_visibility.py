"""Opt in to listing configuration inbounds in the host editor."""

import sqlalchemy as sa
from alembic import op

revision = "91dfe0b835da"
down_revision = "83ed5b0d1cb7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("core_configs", "blazecore_saved_configs"):
        op.add_column(table, sa.Column("show_in_hosts", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    for table in ("blazecore_saved_configs", "core_configs"):
        op.drop_column(table, "show_in_hosts")
