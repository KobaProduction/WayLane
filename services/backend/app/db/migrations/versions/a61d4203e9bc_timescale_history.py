"""Store measured traffic in TimescaleDB and retire optional accounting."""

import sqlalchemy as sa
from alembic import op

revision = "a61d4203e9bc"
down_revision = "f1b3d58c0a62"
branch_labels = None
depends_on = None

HOURS = (
    "node_agent_xray_usage_hours",
    "node_agent_blazecore_usage_hours",
    "node_agent_blazecore_peer_hours",
)


def enable_history(connection):
    connection.execute(sa.text("CREATE EXTENSION IF NOT EXISTS timescaledb"))
    connection.execute(sa.text("LOCK TABLE node_agent_registrations IN SHARE ROW EXCLUSIVE MODE"))
    for name in HOURS:
        connection.execute(sa.text(
            "SELECT create_hypertable(CAST(:name AS regclass), by_range('bucket_start', INTERVAL '7 days'), "
            "migrate_data => TRUE, if_not_exists => TRUE, create_default_indexes => FALSE)"
        ), {"name": name})


def upgrade():
    connection = op.get_bind()
    enable_history(connection)
    settings = sa.table("settings", sa.column("general", sa.JSON()))
    general = connection.scalar(sa.select(settings.c.general))
    if general:
        _baseline_disabled_counters(connection, general)
        for key in ("xray_usage_billing_enabled", "blazecore_usage_billing_enabled"):
            general.pop(key, None)
        connection.execute(settings.update().values(general=general))


def _baseline_disabled_counters(connection, general):
    # The first verified sample after an opt-out cannot be billed retroactively.
    if general.get("xray_usage_billing_enabled") is False:
        connection.execute(sa.text("UPDATE node_agent_xray_usage_cursors SET billing_ready = false"))
    if general.get("blazecore_usage_billing_enabled") is False:
        connection.execute(sa.text("UPDATE node_agent_blazecore_usage SET billing_ready = false"))
        connection.execute(sa.text("DELETE FROM node_agent_blazecore_scope_cursors"))
        connection.execute(sa.text("UPDATE node_agent_blazecore_peer_cursors SET billing_ready = false"))
        connection.execute(sa.text(
            "INSERT INTO node_agent_blazecore_peer_rebase (node_uuid) "
            "SELECT node_uuid FROM node_agent_blazecore_profiles ON CONFLICT DO NOTHING"
        ))


def downgrade():
    # Keep data and constraints in ordinary tables. Never drop a shared extension.
    for name in HOURS:
        temp = f"restore_{name}"
        op.execute(f"CREATE TEMP TABLE {temp} ON COMMIT DROP AS SELECT * FROM {name}")
        op.execute(f"DROP TABLE {name}")
        _restore_table(name, temp)


def _restore_table(name, temp):
    peer = name.endswith("_peer_hours")
    columns = [
        sa.Column("node_uuid", sa.String(36), sa.ForeignKey("node_agent_registrations.node_uuid", ondelete="CASCADE"), primary_key=True),
        sa.Column("subscription_uuid", sa.Uuid(as_uuid=True), primary_key=not peer, nullable=False),
        sa.Column("bucket_start", sa.DateTime(timezone=True), primary_key=True),
    ]
    if peer:
        columns.extend([
            sa.Column("peer_id", sa.String(32), primary_key=True),
            sa.Column("config_id", sa.String(36), nullable=False),
            sa.Column("device_id", sa.String(32), nullable=False),
            sa.Column("inbound_tag", sa.String(128), nullable=False),
        ])
    columns.extend(sa.Column(key, sa.BigInteger, nullable=False) for key in ("uplink", "downlink"))
    op.create_table(name, *columns)
    _restore_indexes(name, peer)
    op.execute(f"INSERT INTO {name} SELECT {', '.join(c.name for c in columns)} FROM {temp}")


def _restore_indexes(name, peer):
    indices = ("ix_node_agent_xray_usage_hours_bucket", "ix_blaze_usage_bucket", "ix_blaze_peer_bucket")
    op.create_index(indices[HOURS.index(name)], name, ["bucket_start"])
    if peer:
        op.create_index("ix_blaze_peer_device", name, ["subscription_uuid", "device_id", "bucket_start"])
