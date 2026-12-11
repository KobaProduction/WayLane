"""remove admin subscription domain override

Revision ID: 247b706649ee
Revises: 5c81ae320d19
Create Date: 2026-12-11 13:49:26.383810

"""

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision = "247b706649ee"
down_revision = "5c81ae320d19"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Independent WayLane deployments may have historically used custom
    # subscription domains. Never discard such values during auto-deploy.
    connection = op.get_bind()
    configured_domains = connection.execute(
        sa.text("SELECT count(*) FROM admins WHERE nullif(trim(sub_domain), '') IS NOT NULL")
    ).scalar_one()
    if configured_domains:
        raise RuntimeError(
            "Cannot retire admins.sub_domain while custom domains exist; "
            "review the affected installations and migrate their public URL prefixes first"
        )

    with op.batch_alter_table("admins", schema=None) as batch_op:
        batch_op.drop_column("sub_domain")


def downgrade() -> None:
    with op.batch_alter_table("admins", schema=None) as batch_op:
        batch_op.add_column(sa.Column("sub_domain", sa.VARCHAR(length=256), nullable=True))
