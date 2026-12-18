"""Store immutable typed MCP proposals and bounded operator decisions."""

import sqlalchemy as sa
from alembic import op

revision = "1a6c837b572d"
down_revision = "e4ab9fc21d76"
branch_labels = None
depends_on = None

def upgrade() -> None:
    op.create_table(
        "management_mcp_proposals", sa.Column("proposal_id", sa.String(36), primary_key=True),
        sa.Column("actor", sa.String(64), nullable=False), sa.Column("config_id", sa.String(36), nullable=False),
        sa.Column("revision", sa.Integer, nullable=False), sa.Column("before_mode", sa.String(8), nullable=False),
        sa.Column("before_seconds", sa.Integer, nullable=False), sa.Column("after_mode", sa.String(8), nullable=False),
        sa.Column("after_seconds", sa.Integer, nullable=False), sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("expires", sa.BigInteger, nullable=False), sa.Column("state", sa.String(12), nullable=False),
        sa.Column("operator", sa.String(64)), sa.Column("decided_at", sa.BigInteger),
        sa.Column("applied_revision", sa.Integer),
    )
    op.create_index("ix_management_mcp_proposals_config_actor", "management_mcp_proposals", ["config_id", "actor"])
    op.create_index("ix_management_mcp_proposals_state_expires", "management_mcp_proposals", ["state", "expires"])


def downgrade() -> None:
    op.drop_index("ix_management_mcp_proposals_config_actor", table_name="management_mcp_proposals")
    op.drop_index("ix_management_mcp_proposals_state_expires", table_name="management_mcp_proposals")
    op.drop_table("management_mcp_proposals")
