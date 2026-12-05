"""Persist independent BlazeCore desired state for autonomous Nodes.

Revision ID: 4f7c92b6d831
Revises: d2b7f0a6234e
"""
from alembic import op
import sqlalchemy as sa

revision = "4f7c92b6d831"
down_revision = "d2b7f0a6234e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "node_agent_blazecore_desired",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("image", sa.String(128), nullable=True),
        sa.Column("config", sa.JSON(), nullable=True),
        sa.Column("applied_generation", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("runtime_status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("last_error", sa.String(300), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reported_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("node_agent_blazecore_desired")
