"""Give subscriptions a changeable public UUID and one optional legacy URL."""

import sqlalchemy as sa
from alembic import op

revision = "2ec2b4683d91"
down_revision = "f8de4560c712"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("subscriptions", sa.Column("public_uuid", sa.Uuid(), nullable=True))
    op.execute("UPDATE subscriptions SET public_uuid = uuid")
    # SQLite cannot alter nullability without rebuilding the referenced table.
    if op.get_bind().dialect.name != "sqlite":
        op.alter_column("subscriptions", "public_uuid", existing_type=sa.Uuid(), nullable=False)
    op.add_column("subscriptions", sa.Column("legacy_digest", sa.String(64)))
    op.add_column("subscriptions", sa.Column("legacy_ciphertext", sa.Text()))
    for name in ("legacy_expires_at", "legacy_last_used_at"):
        op.add_column("subscriptions", sa.Column(name, sa.DateTime(timezone=True)))
    for name in ("public_uuid", "legacy_digest"):
        op.create_index(f"ix_subscriptions_{name}", "subscriptions", [name], unique=True)


def downgrade() -> None:
    for name in ("public_uuid", "legacy_digest"):
        op.drop_index(f"ix_subscriptions_{name}", table_name="subscriptions")
    for name in ("legacy_last_used_at", "legacy_expires_at", "legacy_ciphertext", "legacy_digest", "public_uuid"):
        op.drop_column("subscriptions", name)
