"""Retire standalone subscription firewall and response-policy configuration.

The new single configuration document is settings.subscription. Old standalone
policy/scenario rows are intentionally discarded; operator approved a reset.

Revision ID: f8de4560c712
Revises: 247b706649ee
"""

from alembic import op

revision = "f8de4560c712"
down_revision = "247b706649ee"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_table("subscription_response_policy")
    op.drop_table("subscription_firewall_config")


def downgrade() -> None:
    raise NotImplementedError(
        "Subscription Access unification is irreversible: deprecated configuration was intentionally discarded"
    )
