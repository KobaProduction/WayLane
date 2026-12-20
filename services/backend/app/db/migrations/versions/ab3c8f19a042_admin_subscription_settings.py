"""Scope optional subscription integrations and device event destinations by owner."""

import sqlalchemy as sa
from alembic import op

revision = "ab3c8f19a042"
down_revision = "af7b3b820ac1"
branch_labels = None
depends_on = None


def _refresh_admission():
    op.execute("INSERT INTO subscription_reconcile_state (id) SELECT 1 WHERE NOT EXISTS "
               "(SELECT 1 FROM subscription_reconcile_state WHERE id = 1)")
    op.execute("UPDATE subscription_reconcile_state SET requested_revision = requested_revision + 1 WHERE id = 1")


def upgrade():
    op.create_table(
        "admin_subscription_settings",
        sa.Column("admin_id", sa.BigInteger, sa.ForeignKey("admins.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("payment_required", sa.Boolean, nullable=False),
        sa.Column("device_enabled", sa.Boolean, nullable=False),
        sa.Column("config", sa.JSON, nullable=False),
        sa.Column("signing_key", sa.Text),
    )
    # Historical events have no proven owner. Never guess a recipient for them.
    op.add_column("subscription_device_events", sa.Column("admin_id", sa.BigInteger, nullable=True))
    _refresh_admission()


def downgrade():
    _refresh_admission()
    op.drop_column("subscription_device_events", "admin_id")
    op.drop_table("admin_subscription_settings")
