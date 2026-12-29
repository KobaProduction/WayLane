"""Verify the additive migration on a populated device registry."""

from importlib import import_module

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from tests.database import isolated_url


def test_existing_nodes_need_a_fresh_report_after_migration():
    migration = import_module("app.db.migrations.versions.eb08fa52b3c9_peer_presence")
    with sa.create_engine(isolated_url(sync=True)).begin() as connection:
        sql = connection.exec_driver_sql
        sql("CREATE TABLE node_agent_registrations (node_uuid TEXT PRIMARY KEY)")
        sql("INSERT INTO node_agent_registrations VALUES ('original')")
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
            assert sql("SELECT node_uuid, peer_observation FROM node_agent_registrations").one() == ("original", None)
            migration.downgrade()
        assert sql("SELECT * FROM node_agent_registrations").one() == ("original",)


def test_upgrade_preserves_devices_and_cascades_addresses_on_reset():
    migration = import_module("app.db.migrations.versions.da9e42106c15_wireguard_device_leases")
    with sa.create_engine(isolated_url(sync=True)).begin() as connection:
        sql = connection.exec_driver_sql
        sql("CREATE TABLE subscription_hwids (id INTEGER PRIMARY KEY)")
        sql("INSERT INTO subscription_hwids VALUES (1),(2)")
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
            assert sql("SELECT count(*) FROM subscription_hwids").scalar() == 2
            sql("INSERT INTO wireguard_device_leases VALUES (1,'10.1.0.0/16','10.1.0.2/32',decode(repeat('00',32),'hex'),false)")
            sql("DELETE FROM subscription_hwids WHERE id = 1")
            assert sql("SELECT count(*) FROM wireguard_device_leases").scalar() == 0
            migration.downgrade()
        assert sql("SELECT id FROM subscription_hwids").scalars().all() == [2]
        assert "wireguard_device_leases" not in sa.inspect(connection).get_table_names()
