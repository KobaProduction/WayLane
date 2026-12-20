"""Database locks and writes on the same SQLAlchemy session used by the control workers."""

from datetime import UTC, datetime

from sqlalchemy import delete, insert, select, update

from app.blazecore_apply.domain import ApplyConflict
from app.blazecore_control.domain.official import OFFICIAL_IMAGE_CAPABILITY, encode_official_config
from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_RELEASE_SELECTION_CAPABILITY,
    blaze_pilot_config,
)
from app.blazecore_profile.adapters import load_certificate, public_profile
from app.blazecore_profile.domain import BLAZE_PROFILE_CAPABILITY
from app.blazecore_replacement.adapters.guard import replacement_switching
from app.blazecore_usage.adapters import invalidate_blaze_billing, lock_running_blaze
from app.core_configs_catalog.adapters.apply_plan import reject_queued
from app.core_configs_catalog.adapters.document import is_document_source
from app.db.base import begin_immediate_if_sqlite
from app.db.core_occupancy import core_slot_available, power_in_flight, switching
from app.db.crud.settings import read_blazecore_traffic_accounting
from app.db.models import (
    Group,
    node_agent_blazecore_desired as desired,
    node_agent_blazecore_groups as groups,
    node_agent_blazecore_profiles as profiles,
    node_agent_registrations as registrations,
)

from .domain import InvalidSelection, NodeCapabilities, StateConflict


def _deployment_config(command):
    if command.action != "deploy":
        return None
    if command.release is not None:
        return encode_official_config(command.release)
    return blaze_pilot_config(command.image)


class SQLBlazeState:
    def __init__(self, db):
        self.db = db

    async def lock_node(self, node):
        await begin_immediate_if_sqlite(self.db)
        row = (await self.db.execute(select(registrations.c.status, registrations.c.capabilities)
               .where(registrations.c.node_uuid == node).with_for_update())).one_or_none()
        if row and (await replacement_switching(self.db, node) or await switching(self.db, node)):
            raise StateConflict("BlazeCore replacement is in progress")
        caps = (row.capabilities or []) if row else []
        return NodeCapabilities(
            bool(row and row.status == "approved" and BLAZE_CAPABILITY in caps),
            BLAZE_MANAGEMENT_CAPABILITY in caps, BLAZE_RELEASE_SELECTION_CAPABILITY in caps,
            OFFICIAL_IMAGE_CAPABILITY in caps,
        )

    async def desired(self, node, *, lock):
        query = select(desired).where(desired.c.node_uuid == node)
        if lock:
            query = query.with_for_update()
        row = (await self.db.execute(query)).mappings().one_or_none()
        if lock and row and await self.db.scalar(select(power_in_flight("blazecore", node, row["generation"]))):
            raise StateConflict("BlazeCore power change is in progress")
        return row

    async def _save(self, table, node, fields, exists):
        statement = (update(table).where(table.c.node_uuid == node).values(**fields) if exists
                     else insert(table).values(node_uuid=node, **fields))
        await self.db.execute(statement)

    async def write_desired(self, command, generation, *, exists):
        if command.action != "stop" and not await core_slot_available(self.db, command.node, starting_xray=False):
            raise StateConflict("Stop Xray and wait for confirmation before starting BlazeCore")
        fields = {"generation": generation, "action": command.action, "image": command.image,
                  "config": _deployment_config(command),
                  "runtime_status": "pending", "last_error": None, "reported_at": None, "updated_at": datetime.now(UTC)}
        await self._save(desired, command.node, fields, exists)

    async def retain_configuration(self, node, generation):
        await self.db.execute(update(profiles).where(profiles.c.node_uuid == node).values(
            generation=generation, applied_revision=0, status="pending", last_error=None,
            epoch=None, native_generation=None, reported_at=None, updated_at=datetime.now(UTC)))
        await self.db.execute(update(groups).where(groups.c.node_uuid == node).values(generation=generation))

    async def drop_configuration(self, node):
        await self.db.execute(delete(profiles).where(profiles.c.node_uuid == node))
        await self.db.execute(delete(groups).where(groups.c.node_uuid == node))

    async def lock_running(self, node, generation):
        running = await lock_running_blaze(self.db, node, generation, editing=True)
        return running is not None and not await replacement_switching(self.db, node)

    async def supports_profiles(self, node):
        caps = await self.db.scalar(select(registrations.c.capabilities).where(registrations.c.node_uuid == node))
        return BLAZE_PROFILE_CAPABILITY in (caps or [])

    async def public_profile(self, node):
        row = (await self.db.execute(select(profiles).where(profiles.c.node_uuid == node))).mappings().one_or_none()
        return public_profile(row)

    async def lock_profile(self, node):
        return (await self.db.execute(select(profiles).where(profiles.c.node_uuid == node)
                                      .with_for_update())).mappings().one_or_none()

    async def reject_queued(self, node, generation):
        try:
            await reject_queued(self.db, node, generation)
        except ApplyConflict as exc:
            raise StateConflict(str(exc)) from exc

    def has_document(self, row):
        return bool(row and is_document_source(row.get("encrypted_native_config")))

    def native_ports(self, row):
        return (row.get("native_summary") or {}).get("ports", []) if row and row.get("encrypted_native_config") else []

    async def certificate_revision(self, preset_id, host):
        try:
            cert, _ = await load_certificate(self.db, str(preset_id), host, for_binding=True)
        except ValueError as exc:
            raise InvalidSelection("TLS preset does not provide a valid certificate for the hostname") from exc
        return cert["revision"]

    async def write_profile(self, command, revision, certificate, *, exists):
        fields = {"generation": command.generation, "revision": revision, "host": command.host, "ports": command.ports,
                  "preset_id": command.preset_id, "certificate_revision": certificate, "status": "pending",
                  "last_error": None, "epoch": None, "native_generation": None, "reported_at": None,
                  "updated_at": datetime.now(UTC)}
        await self._save(profiles, command.node, fields, exists)

    async def group(self, node):
        return (await self.db.execute(select(groups).where(groups.c.node_uuid == node))).mappings().one_or_none()

    async def enabled_group(self, group_id):
        return await self.db.scalar(select(Group.id).where(Group.id == group_id, Group.is_disabled.is_(False))) is not None

    async def replace_group(self, node, generation, group_id):
        await self.db.execute(delete(groups).where(groups.c.node_uuid == node))
        if group_id is not None:
            await self.db.execute(insert(groups).values(node_uuid=node, group_id=group_id, generation=generation))

    async def billing(self):
        return (await read_blazecore_traffic_accounting(self.db)).enabled

    async def invalidate_billing(self, node):
        await invalidate_blaze_billing(self.db, node)

    async def commit(self):
        await self.db.commit()
