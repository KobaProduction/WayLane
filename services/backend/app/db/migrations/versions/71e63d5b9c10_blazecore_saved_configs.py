"""Save protected reusable BlazeCore documents independently of Nodes."""

from alembic import op
import sqlalchemy as sa

revision = "71e63d5b9c10"
down_revision = "8bbf4e3a79c2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "blazecore_saved_configs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(128), nullable=False, unique=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("encrypted_native_config", sa.Text(), nullable=False),
        sa.Column("encrypted_xhttp_publications", sa.Text(), nullable=True),
        sa.Column("native_summary", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    with op.batch_alter_table("node_agent_blazecore_profiles") as batch:
        batch.add_column(sa.Column("source_config_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("source_config_revision", sa.Integer(), nullable=True))
        batch.create_foreign_key("fk_blaze_profile_saved_config", "blazecore_saved_configs", ["source_config_id"], ["id"], ondelete="SET NULL")


def downgrade() -> None:
    with op.batch_alter_table("node_agent_blazecore_profiles") as batch:
        batch.drop_constraint("fk_blaze_profile_saved_config", type_="foreignkey")
        batch.drop_column("source_config_revision")
        batch.drop_column("source_config_id")
    op.drop_table("blazecore_saved_configs")
