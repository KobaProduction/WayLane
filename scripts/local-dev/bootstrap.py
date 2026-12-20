"""Initialize a private WayLane local-development database and owner.

Never provision owners or test nodes against a remote database.
The bootstrap only accepts its dedicated .runtime/local-dev/waylane-local.sqlite3.
"""

import asyncio
import json
import os
import secrets
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from sqlalchemy import func, insert, select

ROOT = Path(__file__).resolve().parents[2]
RUNTIME = ROOT / ".runtime/local-dev"
DATABASE = RUNTIME / "waylane-local.sqlite3"
CREDENTIALS = RUNTIME / "owner-credentials.json"
EXPECTED_DSN = f"sqlite+aiosqlite:///{DATABASE}"

if os.environ.get("WAYLANE_LOCAL_DEV_BOOTSTRAP") != "yes":
    raise SystemExit("WayLane local database bootstrap must be explicitly enabled")
if os.environ.get("SQLALCHEMY_DATABASE_URL") != EXPECTED_DSN:
    raise SystemExit("Refusing nonlocal WayLane database URL")
if (RUNTIME.parent.is_symlink() or RUNTIME.is_symlink()
        or DATABASE.is_symlink() or CREDENTIALS.is_symlink()):
    raise SystemExit("Symlinked local development paths are not permitted")

from app.db.base import Base, SessionLocal, engine
from app.db.models import (
    JWT,
    Admin,
    AdminRole,
    Group,
    Settings,
    System,
    node_agent_events,
    node_agent_registrations,
)
from app.models.admin import hash_password
from app.models.settings import Subscription as SubscriptionSettings


def seed_subscription_settings(db) -> dict:
    """Create the initial group and configure local subscription delivery."""
    seed = ROOT / "services/backend/app/db/migrations/bootstrap_seed.json"
    data = json.loads(seed.read_text(encoding="utf-8"))
    db.add(Group(name="Базовая", inbounds=[]))
    subscription = data["settings"][0]["subscription"]
    port = int(os.environ.get("WAYLANE_LOCAL_DEV_BACKEND_PORT", "8321"))
    subscription["url_prefix"] = f"http://127.0.0.1:{port}"
    return SubscriptionSettings.model_validate(subscription).model_dump(mode="json")


async def main() -> None:
    RUNTIME.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(RUNTIME, 0o700)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)

    async with SessionLocal() as db:
        if await db.scalar(select(func.count()).select_from(Admin)):
            if not CREDENTIALS.is_file():
                raise SystemExit("Existing isolated admin has no credential file; refusing to replace credentials")
            print("Existing local development database and owner retained")
            return

        if CREDENTIALS.exists():
            raise SystemExit("Existing credential file with empty database; manual fixture diagnosis required")
        role = AdminRole(name="Local Development Owner", is_owner=True)
        db.add(role)
        await db.flush()
        username = "waylane_local_admin"
        password = "WayLaneLocal42!_" + secrets.token_urlsafe(16)
        db.add(Admin(username=username, hashed_password=await hash_password(password), role_id=role.id))
        db.add(JWT(secret_key=secrets.token_hex(32)))
        db.add(System())
        subscription = seed_subscription_settings(db)
        db.add(Settings(
            webhook={"enable": False, "webhooks": [], "days_left": [], "usage_percent": [], "timeout": 30, "recurrent": 3},
            notification_enable={}, subscription=subscription, hwid={}, general={},
        ))

        now = datetime.now(UTC)
        for name, status, capabilities in (
            ("local-node-alpha", "approved", ["docker.rootless.inspect", "xray.protobuf.binary"]),
            ("local-node-beta", "pending", []),
        ):
            node_uuid = str(uuid4())
            await db.execute(insert(node_agent_registrations).values(
                node_uuid=node_uuid,
                secret_hash="0" * 64,
                invitation_id=None,
                display_name=name,
                status=status,
                agent_version="0.1.0",
                capabilities=capabilities,
                created_at=now,
                last_seen_at=now if status == "approved" else None,
            ))
            if status == "approved":
                for index, (kind, event_status, core_id, generation) in enumerate((
                    ("connected", "connected", None, None),
                    ("xray_result", "running", "xray/default", 1),
                    ("node_action_report", "pending", "node/runtime", 2),
                    ("node_action_report", "error", "node/runtime", 2),
                    ("disconnected", "disconnected", None, None),
                    ("connected", "connected", None, None),
                )):
                    await db.execute(insert(node_agent_events).values(
                        event_uuid=str(uuid4()),
                        node_uuid=node_uuid,
                        created_at=now - timedelta(minutes=7 - index),
                        kind=kind,
                        status=event_status,
                        core_id=core_id,
                        generation=generation,
                    ))

        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(CREDENTIALS, flags, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            json.dump({"username": username, "password": password}, output)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        await db.commit()
        print("WayLane local database initialized: owner, two example nodes and six events")

    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
