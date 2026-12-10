"""Keep operator-attested public XHTTP mappings encrypted and revision-bound."""

from alembic import op
import sqlalchemy as sa

revision = "8bbf4e3a79c2"
down_revision = "e42b81d3f0ac"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("node_agent_blazecore_profiles") as batch:
        batch.add_column(sa.Column("encrypted_xhttp_publications", sa.Text(), nullable=True))
        batch.add_column(sa.Column("xhttp_publications_revision", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("node_agent_blazecore_profiles") as batch:
        batch.drop_column("xhttp_publications_revision")
        batch.drop_column("encrypted_xhttp_publications")
