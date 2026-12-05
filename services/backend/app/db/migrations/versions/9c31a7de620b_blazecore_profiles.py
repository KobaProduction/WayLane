"""Add public managed BlazeCore profile, lease evidence and billing baseline."""
from alembic import op
import sqlalchemy as sa

revision = "9c31a7de620b"
down_revision = "7b2e9c04a613"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "node_agent_blazecore_profiles",
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey(
            "node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("applied_revision", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("host", sa.String(253), nullable=True),
        sa.Column("ports", sa.JSON(), nullable=False),
        sa.Column("preset_id", sa.String(36), sa.ForeignKey("tls_presets.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("certificate_revision", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("epoch", sa.String(36), nullable=True),
        sa.Column("native_generation", sa.String(20), nullable=True),
        sa.Column("last_error", sa.String(64), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reported_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_node_agent_blazecore_profiles_preset",
                    "node_agent_blazecore_profiles", ["preset_id"])
    with op.batch_alter_table("node_agent_blazecore_usage") as batch:
        batch.add_column(sa.Column("lease_expires_at", sa.String(20), nullable=True))
        batch.add_column(sa.Column("issued_expiry", sa.String(20), nullable=True))
        batch.add_column(sa.Column("issued_revision", sa.String(20), nullable=True))
        batch.add_column(sa.Column("issued_sync_id", sa.String(36), nullable=True))
        batch.add_column(sa.Column("issued_credential_digest", sa.String(64), nullable=True))
        batch.add_column(sa.Column("confirmed_credential_digest", sa.String(64), nullable=True))
        batch.add_column(sa.Column("issued_profile_revision", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("confirmed_profile_revision", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("lease_observed_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("billing_ready", sa.Boolean(), nullable=False, server_default=sa.text("false")))


def downgrade() -> None:
    with op.batch_alter_table("node_agent_blazecore_usage") as batch:
        for name in ("billing_ready", "lease_observed_at", "confirmed_profile_revision",
                     "issued_profile_revision", "issued_revision", "issued_expiry", "lease_expires_at",
                     "issued_sync_id", "issued_credential_digest", "confirmed_credential_digest"):
            batch.drop_column(name)
    op.drop_index("ix_node_agent_blazecore_profiles_preset", table_name="node_agent_blazecore_profiles")
    op.drop_table("node_agent_blazecore_profiles")
