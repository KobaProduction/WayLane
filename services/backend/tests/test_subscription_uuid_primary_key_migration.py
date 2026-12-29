"""In-place numeric-to-UUID migration retains dependent rows and queued events."""

import json
import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import psycopg

from tests.database import isolated_url

BACKEND = Path(__file__).resolve().parents[1]
CHILD_TABLES = (
    "node_subscription_usages",
    "notification_reminders",
    "subscription_hwids",
    "subscription_updates",
    "subscription_usage_logs",
    "subscriptions_groups_association",
    "subscription_device_events",
)


def _upgrade(database: str, revision: str) -> None:
    env = {
        **os.environ,
        "SQLALCHEMY_DATABASE_URL": database,
        "SQLALCHEMY_MIGRATION_DATABASE_URL": database,
    }
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", revision],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=90,
    )
    assert result.returncode == 0, result.stdout + result.stderr[-4000:]


def test_uuid_primary_key_migration_keeps_devices_traffic_and_queued_webhooks(tmp_path):
    database = isolated_url()
    _upgrade(database, "a1c75e8db902")

    canonical = uuid4()
    old_id = 4711
    event_id = str(uuid4())
    created_at = "2026-11-08 00:00:00"
    with psycopg.connect(database.replace("postgresql+asyncpg:", "postgresql:")) as db:
        db.execute(
            """INSERT INTO subscriptions
               (id, uuid, status, used_traffic, entitlement, entitlement_revision,
                policy_revision, access_generation, access_nonce)
               VALUES (%s, %s, 'active', 150, 'active', 1, 2, 3, %s)""",
            (old_id, canonical, b"0123456789abcdef"),
        )
        db.execute("INSERT INTO groups(id, name) VALUES (77, 'migration-group')")
        db.execute(
            "INSERT INTO node_subscription_usages(subscription_id, created_at, used_traffic) VALUES (%s, %s, 31)",
            (old_id, created_at),
        )
        db.execute(
            "INSERT INTO notification_reminders(subscription_id, type, created_at, threshold) VALUES (%s, 'data_usage', %s, 80)",
            (old_id, created_at),
        )
        db.execute(
            "INSERT INTO subscription_hwids(subscription_id, hwid, created_at, last_used_at) VALUES (%s, 'device-a', %s, %s)",
            (old_id, created_at, created_at),
        )
        db.execute(
            "INSERT INTO subscription_updates(subscription_id, created_at, user_agent) VALUES (%s, %s, 'Happ/1')",
            (old_id, created_at),
        )
        db.execute(
            "INSERT INTO subscription_usage_logs(subscription_id, used_traffic_at_reset, reset_at) VALUES (%s, 66, %s)",
            (old_id, created_at),
        )
        db.execute("INSERT INTO subscriptions_groups_association(subscription_id, groups_id) VALUES (%s, 77)", (old_id,))
        db.execute(
            "INSERT INTO subscription_device_events(id, event_type, subscription_id, payload) VALUES (%s, 'device.added', %s, %s)",
            (event_id, old_id, json.dumps({
                "id": event_id,
                "type": "device.added",
                "user_id": old_id,
                "username": "retired-username",
                "details": {"device_os": "Android"},
            })),
        )

        db.execute(
            "UPDATE admin_roles SET access = %s, permissions = %s WHERE id = 1",
            (json.dumps({"allowed_group_ids": [77], "allowed_template_ids": [1], "require_template": True}),
             json.dumps({"templates": {"read": True}, "subscriptions": {"read": 2, "activate_next_plan": 2}})),
        )
        db.execute("INSERT INTO next_plans(subscription_id, data_limit) VALUES (%s, 1000)", (old_id,))
    _upgrade(database, "head")
    with psycopg.connect(database.replace("postgresql+asyncpg:", "postgresql:")) as db:
        def columns(table):
            return {r[0] for r in db.execute(
                "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=%s",
                (table,),
            )}

        tables = {row[0] for row in db.execute("SELECT tablename FROM pg_tables WHERE schemaname='public'")}
        assert tables.isdisjoint({"client_templates", "subscription_templates", "next_plans", "template_group_association"})
        assert "subscription_templates" not in columns("hosts")
        access, permissions = db.execute("SELECT access, permissions FROM admin_roles WHERE id = 1").fetchone()
        assert access == {"allowed_group_ids": [77]}
        assert permissions == {"subscriptions": {"read": 2}}
        primary_key = {r[0] for r in db.execute(
            "SELECT attname FROM pg_attribute a JOIN pg_index i ON a.attrelid=i.indrelid "
            "WHERE i.indisprimary AND i.indrelid='subscriptions'::regclass AND a.attnum=ANY(i.indkey)"
        )}
        assert primary_key == {"uuid"}
        assert "id" not in columns("subscriptions")
        for table in CHILD_TABLES:
            assert "subscription_id" not in columns(table)
        assert db.execute("SELECT uuid, public_uuid, legacy_digest FROM subscriptions").fetchone() == (
            canonical, canonical, None,
        )
        for table in CHILD_TABLES:
            row = db.execute(f"SELECT subscription_uuid FROM {table}").fetchone()
            assert row is not None and row[0] == canonical, table
            assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 1
            if table != "subscription_device_events":
                assert db.execute(
                    "SELECT 1 FROM pg_constraint WHERE conrelid=%s::regclass AND confrelid='subscriptions'::regclass "
                    "AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (subscription_uuid) REFERENCES subscriptions(uuid)%%'",
                    (table,),
                ).fetchone(), table
        payload = db.execute("SELECT payload FROM subscription_device_events").fetchone()[0]
        assert payload["subscription_uuid"] == str(canonical)
        assert payload["type"] == "device.added"
        assert payload["details"]["device_os"] == "Android"
        assert set(payload).isdisjoint({"user_id", "username", "hwid", "subscription_id"})
