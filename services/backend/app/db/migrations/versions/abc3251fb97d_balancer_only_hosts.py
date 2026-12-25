"""Keep selected hosts available exclusively inside Xray balancers."""

import sqlalchemy as sa
from alembic import op

revision = "abc3251fb97d"
down_revision = "eb08fa52b3c9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("hosts", sa.Column("balancer_only", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("hosts", "balancer_only")
