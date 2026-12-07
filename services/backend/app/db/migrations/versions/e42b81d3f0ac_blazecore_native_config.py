"""Store editable native BlazeCore JSON at rest with its profile revision."""

from alembic import op
import sqlalchemy as sa

revision = "e42b81d3f0ac"
down_revision = "71c37a8b5ba7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("node_agent_blazecore_profiles") as batch:
        batch.add_column(sa.Column("encrypted_native_config", sa.Text(), nullable=True))
        batch.add_column(sa.Column("native_summary", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("node_agent_blazecore_profiles") as batch:
        batch.drop_column("native_summary")
        batch.drop_column("encrypted_native_config")
