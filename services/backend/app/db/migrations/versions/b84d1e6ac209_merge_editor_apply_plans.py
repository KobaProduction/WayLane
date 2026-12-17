"""Join Subscription Access and editor lineage without rewriting active native data."""

import sqlalchemy as sa
from alembic import op

revision = "b84d1e6ac209"
down_revision = ("ef64a9c175ab", "2ec2b4683d91")
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Legacy ciphertext and preset pointers remain untouched. New drafts are explicitly JSON v1.
    op.create_table(
        "blazecore_apply_plans",
        sa.Column(
            "node_uuid", sa.String(36),
            sa.ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True,
        ),
        sa.Column("operation_id", sa.String(36), nullable=False, unique=True),
        sa.Column("config_id", sa.String(36), nullable=False),
        sa.Column("config_revision", sa.Integer(), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("profile_revision", sa.Integer(), nullable=False),
        sa.Column("expires", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("candidate", sa.Text()),
        sa.Column("receipt", sa.JSON()),
    )


def downgrade() -> None:
    op.drop_table("blazecore_apply_plans")
