"""Keep Xray install approval independent from the serving desired generation."""

import sqlalchemy as sa

from alembic import op

revision = "ab41d63e592c"
down_revision = "981f751a42ce"
branch_labels = None
depends_on = None


def upgrade() -> None:
    table = "node_agent_xray_desired"
    op.add_column(table, sa.Column("release_install_operation_id", sa.String(36), nullable=True))
    op.add_column(table, sa.Column("release_install_image", sa.String(128), nullable=True))
    op.add_column(table, sa.Column("release_install_observed_generation", sa.Integer(), nullable=True))
    op.create_table(
        "node_agent_xray_release_installs",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("operation_id", sa.String(36), nullable=False, unique=True),
        sa.Column("actor_id", sa.BigInteger(), nullable=False),
        sa.Column("phase", sa.String(24), nullable=False),
        sa.Column("baseline", sa.JSON(), nullable=False),
        sa.Column("release_id", sa.String(32), nullable=False),
        sa.Column("artifact", sa.JSON(), nullable=False),
        sa.Column("expires_at", sa.BigInteger(), nullable=False),
        sa.Column("outcome", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("node_agent_xray_release_installs")
    table = "node_agent_xray_desired"
    op.drop_column(table, "release_install_observed_generation")
    op.drop_column(table, "release_install_image")
    op.drop_column(table, "release_install_operation_id")
