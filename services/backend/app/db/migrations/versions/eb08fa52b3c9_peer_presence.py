"""Bind peer availability to the current authenticated control stream."""

import sqlalchemy as sa
from alembic import op

revision = "eb08fa52b3c9"
down_revision = "da9e42106c15"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("node_agent_registrations", sa.Column("peer_observation", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("node_agent_registrations", "peer_observation")
