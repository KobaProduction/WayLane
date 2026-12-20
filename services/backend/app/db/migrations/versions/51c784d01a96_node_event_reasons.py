"""Preserve the accepted operation and bounded reason code with each Node result."""

import sqlalchemy as sa
from alembic import op

revision = "51c784d01a96"
down_revision = "3428de0c791a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("node_agent_events", sa.Column("operation", sa.String(24), nullable=True))
    op.add_column("node_agent_events", sa.Column("error_code", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("node_agent_events", "error_code")
    op.drop_column("node_agent_events", "operation")
