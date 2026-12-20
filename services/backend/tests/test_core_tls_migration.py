"""A shared Core must not silently spread one installation's key to a different deployment."""

import json
import runpy
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def _upgrade(conn):
    path = Path("app/db/migrations/versions/af7b3b820ac1_core_tls_references.py")
    with Operations.context(MigrationContext.configure(conn)):
        runpy.run_path(str(path))["upgrade"]()


@pytest.mark.parametrize("conflict", [False, True])
def test_migration_preserves_sources_and_rejects_mixed_tls_assignments(conflict):
    with sa.create_engine("sqlite://").begin() as conn:
        for ddl in (
            "core_configs(id INTEGER PRIMARY KEY, config JSON)",
            "node_agent_xray_desired(node_uuid, source_core_id, config JSON, generation, runtime_status, action)",
            "node_agent_tls_bindings(node_uuid, inbound_tag, preset_id)",
            "tls_bindings(core_id, inbound_tag, preset_id)",
            "node_agent_blazecore_profiles(node_uuid, source_config_id, source_config_revision)",
            "blazecore_saved_configs(id, revision)",
            "blazecore_preset_bindings(config_id, block_id, insertion_mode, target_pointer)",
            "composable_preset_blocks(id, kind, dependencies JSON)",
        ):
            conn.exec_driver_sql("CREATE TABLE " + ddl)
        raw = json.dumps({"inbounds": [{"tag": "in", "streamSettings": {"security": "tls"}}]})
        conn.exec_driver_sql("INSERT INTO core_configs VALUES (1, ?)", (raw,))
        conn.exec_driver_sql("INSERT INTO node_agent_xray_desired VALUES ('x',1,?,3,'running','deploy')", (raw,))
        conn.exec_driver_sql("INSERT INTO node_agent_tls_bindings VALUES ('x','in','shared')")
        if conflict:
            conn.exec_driver_sql("INSERT INTO node_agent_xray_desired VALUES ('y',1,?,3,'running','deploy')", (raw,))
            with pytest.raises(RuntimeError, match="different TLS assignments"):
                _upgrade(conn)
            assert conn.exec_driver_sql("SELECT config FROM core_configs").scalar() == raw
            assert conn.exec_driver_sql("SELECT count(*) FROM node_agent_tls_bindings").scalar() == 1
            return
        conn.exec_driver_sql("INSERT INTO node_agent_blazecore_profiles VALUES ('b','saved',4)")
        conn.exec_driver_sql("INSERT INTO blazecore_saved_configs VALUES ('saved',4)")
        conn.exec_driver_sql("INSERT INTO blazecore_preset_bindings VALUES ('saved','b','merge','/slot')")
        deps = json.dumps([{"kind": "tls", "id": "shared"}])
        conn.exec_driver_sql("INSERT INTO composable_preset_blocks VALUES ('b','tls-pair',?)", (deps,))
        _upgrade(conn)
        for table in ("core_configs", "node_agent_xray_desired"):
            doc = json.loads(conn.exec_driver_sql("SELECT config FROM " + table).scalar())
            tls = doc["inbounds"][0]["streamSettings"]["tlsSettings"]
            assert tls["certificates"] == [{"waylaneTlsPresetId": "shared"}]
        assert conn.exec_driver_sql("SELECT generation FROM node_agent_xray_desired").scalar() == 4
        refs = conn.exec_driver_sql("SELECT tls_references FROM node_agent_blazecore_profiles").scalar()
        assert json.loads(refs) == [{"id": "shared", "pointer": "/slot"}]
        assert {"node_agent_tls_bindings", "tls_bindings"}.isdisjoint(sa.inspect(conn).get_table_names())
