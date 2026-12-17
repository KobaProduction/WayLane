"""Add an internal ledger for deferred Xray certificate delivery."""

import sqlalchemy as sa
from alembic import op

revision = "e4ab9fc21d76"
down_revision = "d67e4cbf903a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "xray_tls_refresh_pending",
        sa.Column("node_uuid", sa.String(36), primary_key=True),
        sa.Column("preset_id", sa.String(36), primary_key=True),
        sa.Column("attempts", sa.Integer, nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_xray_tls_refresh_pending_due", "xray_tls_refresh_pending", ["next_attempt_at", "node_uuid"],
    )


def downgrade() -> None:
    op.drop_index("ix_xray_tls_refresh_pending_due", table_name="xray_tls_refresh_pending")
    op.drop_table("xray_tls_refresh_pending")
