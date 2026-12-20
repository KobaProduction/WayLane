"""Move Xray TLS selection into the inbound. Preserve deployed BlazeCore TLS slots."""

import json
from collections import defaultdict

import sqlalchemy as sa
from alembic import op

revision = "af7b3b820ac1"
down_revision = "91dfe0b835da"
branch_labels = None
depends_on = None


def _set_certificates(config, links):
    serialized = isinstance(config, str)
    data = json.loads(config) if serialized else config
    missing = set(links)
    for inbound in (data or {}).get("inbounds", []):
        tag = inbound.get("tag")
        if tag not in links:
            continue
        stream = inbound.get("streamSettings", {})
        if stream.get("security") != "tls" or tag not in missing:
            raise RuntimeError("Resolve ambiguous TLS inbound before migrating certificates")
        tls = stream.setdefault("tlsSettings", {})
        tls["certificates"] = [{"waylaneTlsPresetId": links[tag]}]
        missing.remove(tag)
    if missing:
        raise RuntimeError("Resolve missing TLS inbounds before migrating certificates")
    return json.dumps(data) if serialized else data


def _merge(target, tag, preset):
    if target.setdefault(tag, preset) != preset:
        raise RuntimeError("Split shared Xray configurations with different TLS certificates before upgrading")


def _assignments(db, desired):
    nodes, cores = defaultdict(dict), defaultdict(dict)
    for node, tag, preset in db.execute(sa.text("SELECT node_uuid, inbound_tag, preset_id FROM node_agent_tls_bindings")):
        _merge(nodes[node], tag, preset)
    for core, tag, preset in db.execute(sa.text("SELECT core_id, inbound_tag, preset_id FROM tls_bindings")):
        _merge(cores[core], tag, preset)
    active = dict(db.execute(sa.select(desired.c.node_uuid, desired.c.source_core_id)).all())
    for node, links in nodes.items():
        if node not in active:
            raise RuntimeError("Resolve orphaned TLS bindings before upgrading")
        if active[node] is not None:
            for tag, preset in links.items():
                _merge(cores[active[node]], tag, preset)
    for node, core in active.items():
        if core in cores and cores[core] != nodes.get(node):
            raise RuntimeError("Split shared Xray configurations with different TLS assignments before upgrading")
    return nodes, cores


def _migrate(db):
    desired = sa.table("node_agent_xray_desired", sa.column("node_uuid"), sa.column("source_core_id"),
                       sa.column("config", sa.JSON()))
    saved = sa.table("core_configs", sa.column("id"), sa.column("config", sa.JSON()))
    nodes, cores = _assignments(db, desired)
    writes = []
    for table, field, groups in [(desired, desired.c.node_uuid, nodes), (saved, saved.c.id, cores)]:
        for identifier, links in groups.items():
            config = db.execute(sa.select(table.c.config).where(field == identifier)).scalar_one()
            writes.append(table.update().where(field == identifier).values(config=_set_certificates(config, links)))
    for statement in writes:
        db.execute(statement)
    for node in nodes:
        db.execute(sa.text("""
            UPDATE node_agent_xray_desired
            SET generation=generation+1, action='reconfigure', runtime_status='pending'
            WHERE node_uuid=:node AND runtime_status='running' AND action!='stop'
        """), {"node": node})


def _profiles(db):
    query = sa.text("""
        SELECT p.node_uuid, p.source_config_revision, c.revision, b.target_pointer, t.dependencies
        FROM node_agent_blazecore_profiles p JOIN blazecore_saved_configs c ON c.id=p.source_config_id
        JOIN blazecore_preset_bindings b ON b.config_id=c.id JOIN composable_preset_blocks t ON t.id=b.block_id
        WHERE t.kind='tls-pair' AND b.insertion_mode='merge'
    """)
    result = defaultdict(list)
    for node, deployed, saved, pointer, deps in db.execute(query):
        if deployed != saved:
            raise RuntimeError("Reconcile stale BlazeCore TLS configuration before upgrading")
        deps = json.loads(deps) if isinstance(deps, str) else deps
        if len(deps) == 1 and deps[0]["kind"] == "tls":
            result[node].append({"id": deps[0]["id"], "pointer": pointer})
    return result


def upgrade():
    refs = _profiles(op.get_bind())
    _migrate(op.get_bind())
    op.add_column("node_agent_blazecore_profiles", sa.Column("tls_references", sa.JSON()))
    op.add_column("node_agent_blazecore_profiles", sa.Column("tls_refresh_operation", sa.String(36)))
    op.add_column("node_agent_blazecore_profiles", sa.Column("tls_refresh_at", sa.DateTime(timezone=True)))
    profiles = sa.table("node_agent_blazecore_profiles", sa.column("node_uuid"), sa.column("tls_references", sa.JSON()))
    for node, slots in refs.items():
        op.get_bind().execute(profiles.update().where(profiles.c.node_uuid == node).values(tls_references=slots))
    op.drop_table("node_agent_tls_bindings")
    op.drop_table("tls_bindings")


def downgrade():
    raise RuntimeError("Multiple TLS certificates per inbound cannot be represented by node bindings. Restore a backup.")
