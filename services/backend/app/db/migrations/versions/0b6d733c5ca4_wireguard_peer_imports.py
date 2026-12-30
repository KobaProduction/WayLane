"""Preserve static WireGuard device bindings and undated opening counters."""

import sqlalchemy as sa
from alembic import op

revision = "0b6d733c5ca4"
down_revision = "a61d4203e9bc"
branch_labels = None
depends_on = None


def _archive_columns():
    return (
        sa.Column("snapshot_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("upload", sa.BigInteger),
        sa.Column("download", sa.BigInteger),
    )


def upgrade() -> None:
    op.create_table(
        "wireguard_peer_imports",
        sa.Column("device_id", sa.BigInteger, sa.ForeignKey("subscription_hwids.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("node_uuid", sa.String(36), nullable=False),
        sa.Column("inbound_tag", sa.String(128), nullable=False),
        sa.Column("public_key", sa.String(44), nullable=False),
        sa.Column("routes", sa.JSON, nullable=False),
        sa.Column("dns", sa.Text, nullable=False),
        sa.Column("client_routes", sa.Text, nullable=False),
        sa.Column("enabled", sa.Boolean, nullable=False, server_default="true"),
        sa.Column("generation", sa.BigInteger, nullable=False, server_default="1"),
        sa.Column("revision", sa.Integer, nullable=False, server_default="1"),
        sa.Column("peer_endpoint", sa.Text, nullable=False, server_default=""),
        sa.Column("peer_keepalive", sa.Integer, nullable=False, server_default="0"),
        sa.Column("remote_endpoint", sa.Text, nullable=False),
        sa.Column("mtu", sa.Integer, nullable=False),
        sa.Column("keepalive", sa.Integer, nullable=False),
        *_archive_columns(),
        sa.UniqueConstraint("node_uuid", "inbound_tag", "public_key"),
    )


def downgrade() -> None:
    op.drop_table("wireguard_peer_imports")
