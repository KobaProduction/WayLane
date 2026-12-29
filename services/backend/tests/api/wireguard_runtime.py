"""Applied, peer-capable native profiles for the HTTP client-format tests."""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import delete, insert

from app.blazecore_control.domain.release import BLAZE_STABLE_IMAGE, blaze_pilot_config
from app.core_configs_catalog.adapters.document import encode_source
from app.core_configs_catalog.adapters.repository import create_empty_saved
from app.core_configs_catalog.adapters.wireguard_inventory import PEER_CAPABILITIES
from app.db.models import (
    blazecore_saved_configs as saved,
    node_agent_blazecore_desired as desired,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
)
from tests.api import TestSession
from tests.test_saved_blazecore_wireguard_editor import sample


async def install_native(name, port, address, *, private_key=None):
    entry = sample()
    entry.update(name=name, address=f"0.0.0.0:{port}")
    entry["protocol"]["addresses"] = [address]
    entry["protocol"]["peers"] = []
    if private_key:
        entry["protocol"].update(private_key=private_key, mtu=1420)
    blob = encode_source([entry])
    now, node, epoch = datetime.now(UTC), str(uuid4()), str(uuid4())
    async with TestSession() as db:
        source = await create_empty_saved(db, name, blob, commit=False)
        await db.execute(insert(registrations).values(
            node_uuid=node, secret_hash=uuid4().hex, display_name=name, status="approved",
            agent_version="test", capabilities=sorted(PEER_CAPABILITIES), created_at=now, last_seen_at=now,
            peer_observation={"peer_traffic_ready": True, "session": str(uuid4()), "at": now.timestamp(), "generation": 1,
                              "epoch": epoch, "runtime_generation": "1"}))
        await db.execute(insert(desired).values(
            node_uuid=node, generation=1, applied_generation=1, action="deploy", runtime_status="running", updated_at=now,
            image=BLAZE_STABLE_IMAGE, config=blaze_pilot_config(BLAZE_STABLE_IMAGE)))
        await db.execute(insert(profiles).values(
            node_uuid=node, generation=1, revision=1, applied_revision=1, ports={}, status="applied",
            source_config_id=source["id"], source_config_revision=1, encrypted_native_config=blob,
            native_summary={"names": [name], "ports": [port], "listener_count": 1},
            epoch=epoch, native_generation="1", updated_at=now))
        await db.commit()
        return node, source["id"]


async def remove_native(nodes):
    async with TestSession() as db:
        for node, source in nodes:
            await db.execute(delete(profiles).where(profiles.c.node_uuid == node))
            await db.execute(delete(desired).where(desired.c.node_uuid == node))
            await db.execute(delete(registrations).where(registrations.c.node_uuid == node))
            await db.execute(delete(saved).where(saved.c.id == source))
        await db.commit()
