"""Link assigned tunnel addresses to the existing subscription devices."""

import sqlalchemy as sa
from alembic import op

revision = "da9e42106c15"
down_revision = "ce8a4b032e21"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "wireguard_device_leases",
        sa.Column("device_id", sa.BigInteger().with_variant(sa.Integer(), "sqlite"),
                  sa.ForeignKey("subscription_hwids.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("network", sa.String(64), primary_key=True),
        sa.Column("address", sa.String(64), nullable=False, unique=True),
        sa.Column("key_seed", sa.LargeBinary(32), nullable=False),
        sa.Column("reserved", sa.Boolean(), nullable=False),
    )
    op.create_index("ix_wireguard_device_leases_network", "wireguard_device_leases", ["network"])


def downgrade():
    op.drop_table("wireguard_device_leases")
