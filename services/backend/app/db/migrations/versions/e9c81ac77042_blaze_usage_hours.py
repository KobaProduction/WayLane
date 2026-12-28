"""Separate verified BlazeCore usage hours and scoped counter baselines."""

import sqlalchemy as sa
from alembic import op

revision = "e9c81ac77042"
down_revision = "abc3251fb97d"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "node_agent_blazecore_usage_hours",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("subscription_uuid", sa.Uuid(as_uuid=True), primary_key=True),
        sa.Column("bucket_start", sa.DateTime(timezone=True), primary_key=True),
        sa.Column("uplink", sa.BigInteger, nullable=False),
        sa.Column("downlink", sa.BigInteger, nullable=False),
    )
    _create_scoped_cursors()


def _create_scoped_cursors() -> None:
    op.create_table(
        "node_agent_blazecore_scope_cursors",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("subscription_uuid", sa.Uuid(as_uuid=True), primary_key=True),
        sa.Column("tag", sa.String(64), primary_key=True),
        sa.Column("epoch", sa.String(36), nullable=False),
        sa.Column("generation", sa.Integer, nullable=False),
        sa.Column("profile_revision", sa.Integer, nullable=False),
        sa.Column("credential_digest", sa.String(64), nullable=False),
        sa.Column("expires", sa.BigInteger, nullable=False),
        sa.Column("uplink", sa.String(20), nullable=False),
        sa.Column("downlink", sa.String(20), nullable=False),
    )
    op.create_index("ix_blaze_usage_bucket", "node_agent_blazecore_usage_hours", ["bucket_start"])


def downgrade() -> None:
    op.drop_table("node_agent_blazecore_scope_cursors")
    op.drop_table("node_agent_blazecore_usage_hours")
