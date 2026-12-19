"""Remember which shared document an Xray generation was compiled from."""

import sqlalchemy as sa
from alembic import op

revision = "3428de0c791a"
down_revision = "ab41d63e592c"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "node_core_commands",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("operation", sa.String(16), primary_key=True),
        sa.Column("operation_id", sa.String(36), nullable=False, unique=True),
        sa.Column("generation", sa.Integer, nullable=False),
        sa.Column("engine", sa.String(16), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("request", sa.JSON(), nullable=False),
        sa.Column("events", sa.JSON(), nullable=False),
        sa.Column("expires_at", sa.BigInteger, nullable=False),
    )
    op.create_table(
        "node_xray_document_sources",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey("node_agent_xray_desired.node_uuid", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("config_id", sa.String(36), sa.ForeignKey("blazecore_saved_configs.id", ondelete="RESTRICT"),
                  nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("node_core_commands")
    op.drop_table("node_xray_document_sources")
