"""The additive editor heads must preserve rows already written by Main."""

from datetime import UTC, datetime
from uuid import uuid4

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from cryptography.fernet import Fernet
from sqlalchemy import MetaData, Table, create_engine, inspect, select

MAIN_HEAD = "2ec2b4683d91"
EDITOR_BASE = "c8d762aa9031"
HEAD = "b84d1e6ac209"


def _table(conn, name):
    return Table(name, MetaData(), autoload_with=conn)


def _seed_main(conn):
    now = datetime.now(UTC)
    node, config = str(uuid4()), str(uuid4())
    vault = Fernet(Fernet.generate_key())
    saved_ciphertext = vault.encrypt(b'[{"name":"legacy-saved","kind":"fixture"}]').decode("ascii")
    node_ciphertext = vault.encrypt(b'[{"name":"legacy-live","kind":"fixture"}]').decode("ascii")
    now_values = {"created_at": now, "updated_at": now}
    rows = {
        "node_agent_registrations": dict(
            node_uuid=node, secret_hash="a" * 64, display_name="synthetic",
            status="approved", agent_version="fixture", capabilities=[], created_at=now,
        ),
        "blazecore_saved_configs": dict(
            id=config, name="legacy", revision=9, encrypted_native_config=saved_ciphertext,
            native_summary={}, **now_values,
        ),
        "node_agent_blazecore_profiles": dict(
            node_uuid=node, generation=3, revision=7, ports={}, encrypted_native_config=node_ciphertext,
            source_config_id=config, source_config_revision=9, updated_at=now,
        ),
        "node_agent_awg_desired": dict(node_uuid=node, generation=6, action="deploy", updated_at=now),
    }
    for name, values in rows.items():
        conn.execute(_table(conn, name).insert().values(**values))
    for number, kind in enumerate(("xray", "wg"), start=31):
        conn.execute(_table(conn, "core_configs").insert().values(
            id=number, name=f"existing-{kind}", type=kind, config={"marker": kind}, created_at=now,
        ))
    conn.commit()
    return config, tuple(rows)


def _seed_existing_pointer(conn, config):
    now = datetime.now(UTC)
    block = str(uuid4())
    conn.execute(_table(conn, "composable_preset_blocks").insert().values(
        id=block, name="protected", kind="fragment", engine="blazecore",
        encrypted_document="opaque-synthetic", dependencies=[], created_at=now, updated_at=now,
    ))
    conn.execute(_table(conn, "blazecore_preset_bindings").insert().values(
        config_id=config, block_id=block, pinned_revision=1, created_at=now,
        insertion_mode="replace", target_pointer="/0/protocol/password", target_identity="listener:legacy-saved",
    ))
    conn.commit()


def _snapshot(conn, names):
    return {name: conn.execute(select(_table(conn, name))).mappings().all() for name in names}


def test_upgrade_from_real_main_and_editor_schemas_does_not_rewrite_protected_data():
    config = Config("alembic.ini")
    # Ignore all process/deployment DB configuration. The connection is in-memory
    # and explicitly injected into Alembic; the genuine migration chain builds it.
    config.set_main_option("sqlalchemy.url", "sqlite://")
    with create_engine("sqlite://").connect() as conn:
        config.attributes["connection"] = conn
        command.upgrade(config, MAIN_HEAD)
        assert MigrationContext.configure(conn).get_current_heads() == (MAIN_HEAD,)
        conn.commit()
        saved, names = _seed_main(conn)
        before_editor = _snapshot(conn, names)
        conn.commit()

        command.upgrade(config, EDITOR_BASE)
        assert set(MigrationContext.configure(conn).get_current_heads()) == {MAIN_HEAD, EDITOR_BASE}
        assert _snapshot(conn, names) == before_editor
        conn.commit()
        _seed_existing_pointer(conn, saved)
        names = (*names, "composable_preset_blocks", "blazecore_preset_bindings")
        before_merge = _snapshot(conn, names)
        old_core = _table(conn, "core_configs")
        old_core_columns = list(old_core.c.keys())
        cores_before = conn.execute(select(old_core).order_by(old_core.c.id)).all()
        conn.commit()

        command.upgrade(config, HEAD)
        assert MigrationContext.configure(conn).get_current_heads() == (HEAD,)
        assert _snapshot(conn, names) == before_merge
        core = _table(conn, "core_configs")
        assert conn.execute(select(*(core.c[name] for name in old_core_columns)).order_by(core.c.id)).all() == cores_before
        assert set(conn.scalars(select(core.c.revision)).all()) == {1}
        assert conn.execute(select(core.c.type, core.c.config).where(
            core.c.id.in_((31, 32)),
        ).order_by(core.c.id)).all() == [
            ("xray", {"marker": "xray"}), ("wg", {"marker": "wg"}),
        ]
        for name in ("core_editor_history", "blazecore_apply_plans"):
            assert inspect(conn).has_table(name)
            assert _snapshot(conn, (name,))[name] == []
