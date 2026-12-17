"""Add an internal coalescing reconcile watermark and deferred Node retry ledger."""

import sqlalchemy as sa
from alembic import op

revision = "d67e4cbf903a"
down_revision = "b84d1e6ac209"
branch_labels = None
depends_on = None


def upgrade() -> None:
    _create_reconcile_state()
    _create_deferred_retries()


def _create_reconcile_state() -> None:
    op.create_table(
        "subscription_reconcile_state",
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=False),
        sa.Column("requested_revision", sa.BigInteger, nullable=False, server_default="0"),
        sa.Column("active_revision", sa.BigInteger, nullable=False, server_default="0"),
        sa.Column("completed_revision", sa.BigInteger, nullable=False, server_default="0"),
        sa.Column("after_node_uuid", sa.String(36)),
        sa.Column("failures", sa.Integer, nullable=False, server_default="0"),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("id = 1", name="single_row"),
    )


def _create_deferred_retries() -> None:
    op.create_table(
        "subscription_reconcile_deferred",
        sa.Column("node_uuid", sa.String(36), primary_key=True),
        sa.Column("attempts", sa.Integer, nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_subscription_reconcile_deferred_due",
        "subscription_reconcile_deferred",
        ["next_attempt_at", "node_uuid"],
    )


def downgrade() -> None:
    op.drop_index("ix_subscription_reconcile_deferred_due", table_name="subscription_reconcile_deferred")
    op.drop_table("subscription_reconcile_deferred")
    op.drop_table("subscription_reconcile_state")
