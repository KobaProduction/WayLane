"""Keep the current feed valid and exclude unproven pre-upgrade generations."""

import sqlalchemy as sa
from alembic import op

revision = "ce8a4b032e21"
down_revision = "af2d81b54ce9"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("subscriptions", sa.Column("migration_floor", sa.BigInteger(), nullable=False, server_default="1"))
    op.execute("UPDATE subscriptions SET migration_floor = access_generation WHERE access_generation > 1")


def downgrade():
    op.drop_column("subscriptions", "migration_floor")
