"""Persist one independently fenced BlazeCore replacement per Node."""

import sqlalchemy as sa

from alembic import op

revision = "981f751a42ce"
down_revision = "1a6c837b572d"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "node_agent_blazecore_replacements",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("operation_id", sa.String(36), nullable=False, unique=True),
        sa.Column("actor_id", sa.BigInteger(), nullable=False),
        sa.Column("phase", sa.String(24), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=False),
        sa.Column("baseline", sa.JSON(), nullable=False),
        sa.Column("artifact", sa.JSON(), nullable=False),
        sa.Column("outcome", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("node_agent_blazecore_replacements")
