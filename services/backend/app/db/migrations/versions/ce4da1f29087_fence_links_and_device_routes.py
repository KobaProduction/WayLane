"""Fence link edits and prevent stale events from following a changed destination."""

import sqlalchemy as sa
from alembic import op

revision = "ce4da1f29087"
down_revision = "ab3c8f19a042"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("subscriptions", sa.Column("link_revision", sa.BigInteger, nullable=False, server_default="1"))
    for table in ("admin_subscription_settings", "subscription_device_events"):
        op.add_column(table, sa.Column("device_route", sa.String(32)))
    op.execute("UPDATE admin_subscription_settings SET device_route = 'initial'")
    op.execute("UPDATE subscription_device_events SET status='cancelled', delivery_token=NULL, "
               "lease_until=NULL, next_attempt_at=NULL WHERE status IN ('pending','sending','failed','exhausted')")


def downgrade():
    for table in ("admin_subscription_settings", "subscription_device_events"):
        op.drop_column(table, "device_route")
    op.drop_column("subscriptions", "link_revision")
