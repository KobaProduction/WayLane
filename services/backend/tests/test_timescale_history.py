"""Rehearse switching existing usage to TimescaleDB and rolling back without data loss."""
from datetime import UTC, datetime
from uuid import uuid4

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text

from tests.database import isolated_url


def test_usage_hypertables_preserve_measurements_and_retire_switches():
    engine = create_engine(isolated_url(sync=True))
    with engine.connect() as conn:
        config = Config("alembic.ini")
        config.attributes["connection"] = conn
        previous = "f1b3d58c0a62"
        command.upgrade(config, previous)
        node = str(uuid4())
        params = {"node": node, "subject": uuid4(), "bucket": datetime.now(UTC)}
        conn.execute(text("""
            INSERT INTO node_agent_registrations
            (node_uuid, secret_hash, display_name, status, agent_version, capabilities, created_at)
            VALUES (:node, 'test', 'local', 'approved', 'test', '{}', now())
        """), params)
        conn.execute(text("""
            INSERT INTO node_agent_xray_usage_hours
            (node_uuid, subscription_uuid, bucket_start, uplink, downlink)
            VALUES (:node, :subject, :bucket, 5, 7)
        """), params)
        conn.execute(text("""
            UPDATE settings SET general = '{"xray_usage_billing_enabled": false,
                "blazecore_usage_billing_enabled": false,"default_method":"aes-256-gcm"}'
        """))
        conn.commit()
        check = text("SELECT uplink, downlink FROM node_agent_xray_usage_hours")
        for _ in range(2):
            command.upgrade(config, "a61d4203e9bc")
            assert conn.scalar(text("""
                SELECT count(*) FROM timescaledb_information.hypertables
                WHERE hypertable_schema='public' AND hypertable_name IN
                ('node_agent_xray_usage_hours','node_agent_blazecore_usage_hours','node_agent_blazecore_peer_hours')
            """)) == 3
            assert conn.execute(check).one() == (5, 7)
            assert conn.scalar(text("SELECT general FROM settings")) == {"default_method": "aes-256-gcm"}
            conn.commit()
            command.downgrade(config, previous)
            assert conn.execute(check).one() == (5, 7)
            conn.commit()
