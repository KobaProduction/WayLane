"""Per-epoch peer high-water marks and directional tunnel traffic."""

import sqlalchemy as sa
from alembic import op

revision = "f1b3d58c0a62"
down_revision = "e9c81ac77042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    _seed_totals()
    op.create_table(
        "node_agent_blazecore_peer_rebase",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
    )
    _create_cursors()
    _create_hours()
    op.create_index("ix_blaze_peer_device", "node_agent_blazecore_peer_hours", ["subscription_uuid", "device_id", "bucket_start"])
    op.create_index("ix_blaze_peer_bucket", "node_agent_blazecore_peer_hours", ["bucket_start"])


def _seed_totals() -> None:
    totals = op.create_table(
        "node_agent_blazecore_totals",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("uplink", sa.BigInteger, nullable=False),
        sa.Column("downlink", sa.BigInteger, nullable=False),
    )
    hours = sa.table("node_agent_blazecore_usage_hours", sa.column("node_uuid"), sa.column("uplink"), sa.column("downlink"))
    source = sa.select(hours.c.node_uuid, sa.func.sum(hours.c.uplink), sa.func.sum(hours.c.downlink))
    op.execute(totals.insert().from_select(["node_uuid", "uplink", "downlink"], source.group_by(hours.c.node_uuid)))


def _create_cursors() -> None:
    op.create_table(
        "node_agent_blazecore_peer_cursors",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("epoch", sa.String(36), primary_key=True),
        sa.Column("detail_id", sa.String(20), primary_key=True),
        sa.Column("peer_id", sa.String(32), nullable=False),
        sa.Column("billing_ready", sa.Boolean, nullable=False),
        sa.Column("uplink", sa.String(20), nullable=False),
        sa.Column("downlink", sa.String(20), nullable=False),
    )


def _create_hours() -> None:
    op.create_table(
        "node_agent_blazecore_peer_hours",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("bucket_start", sa.DateTime(timezone=True), primary_key=True),
        sa.Column("peer_id", sa.String(32), primary_key=True),
        sa.Column("subscription_uuid", sa.Uuid(as_uuid=True), nullable=False),
        sa.Column("config_id", sa.String(36), nullable=False),
        sa.Column("device_id", sa.String(32), nullable=False),
        sa.Column("inbound_tag", sa.String(128), nullable=False),
        sa.Column("uplink", sa.BigInteger, nullable=False),
        sa.Column("downlink", sa.BigInteger, nullable=False),
    )


def downgrade() -> None:
    op.drop_table("node_agent_blazecore_peer_hours")
    op.drop_table("node_agent_blazecore_peer_cursors")
    op.drop_table("node_agent_blazecore_peer_rebase")
    op.drop_table("node_agent_blazecore_totals")
