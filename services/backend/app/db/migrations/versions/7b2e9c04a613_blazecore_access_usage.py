"""Add explicit BlazeCore group binding and diagnostic per-epoch usage."""

from alembic import op
import sqlalchemy as sa

revision = "7b2e9c04a613"
down_revision = "4f7c92b6d831"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "node_agent_blazecore_groups",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("group_id", sa.BigInteger().with_variant(sa.Integer(), "sqlite"),
                  sa.ForeignKey("groups.id", ondelete="CASCADE"), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False),
    )
    op.create_table(
        "node_agent_blazecore_usage",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("epoch", sa.String(36), primary_key=True),
        sa.Column("subscription_uuid", sa.Uuid(as_uuid=True), primary_key=True),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("uplink", sa.String(20), nullable=False),
        sa.Column("downlink", sa.String(20), nullable=False),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("observed_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("node_agent_blazecore_usage")
    op.drop_table("node_agent_blazecore_groups")
