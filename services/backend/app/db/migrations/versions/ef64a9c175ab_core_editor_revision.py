"""Add reversible fenced editor revisions and bounded encrypted history."""

import sqlalchemy as sa
from alembic import op

revision = "ef64a9c175ab"
down_revision = "c8d762aa9031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("core_configs", sa.Column("revision", sa.Integer(), nullable=False, server_default="1"))
    op.create_table(
        "core_editor_history",
        sa.Column("document", sa.String(48), primary_key=True),
        sa.Column("revision", sa.Integer(), primary_key=True),
        sa.Column("xray_id", sa.BigInteger(), sa.ForeignKey("core_configs.id", ondelete="CASCADE")),
        sa.Column("blaze_id", sa.String(36), sa.ForeignKey("blazecore_saved_configs.id", ondelete="CASCADE")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ciphertext", sa.Text(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("core_editor_history")
    op.drop_column("core_configs", "revision")
