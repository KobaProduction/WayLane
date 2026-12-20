"""Use the existing Xray SQL state, document validation and secret hydration boundaries."""

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_configs_catalog.adapters.xray_document import bind_document, shared_profile
from app.core_configs_catalog.adapters.xray_protection import PROTECTED_FIELDS
from app.core_preset_management.domain import CorePresetError
from app.db.base import begin_immediate_if_sqlite
from app.db.core_occupancy import core_slot_available, power_in_flight, switching
from app.db.crud.core import lock_core_config_for_projection
from app.db.models import CoreConfig, node_agent_registrations, node_agent_xray_desired
from app.db.xray_desired import compare_write, insert_initial
from app.xray_admission_projection.adapters import managed_inbound_tags
from app.xray_admission_projection.domain import ManagedSubscriptionError, validate_managed_inbound_baseline
from app.xray_control.domain import AgentDesired, Current, InvalidConfiguration, Node, SavedProfile, StateConflict


class SQLControlState:
    def __init__(self, db):
        self.db = db

    async def begin(self):
        await begin_immediate_if_sqlite(self.db)

    async def node(self, node):
        fields = node_agent_registrations.c
        row = (await self.db.execute(select(fields.status, fields.capabilities).where(
            fields.node_uuid == node).with_for_update())).one_or_none()
        return Node(bool(row and row.status == "approved"), bool(row and
                    "xray.protobuf.binary" in (row.capabilities or [])))

    async def current(self, node, *, row_lock):
        fields = node_agent_xray_desired.c
        query = select(fields.generation, fields.runtime_status, fields.image_version, fields.config, fields.region,
                       fields.source_core_id, fields.action, fields.applied_generation, fields.reported_at).where(
            fields.node_uuid == node)
        if row_lock:
            query = query.with_for_update()
        row = (await self.db.execute(query)).one_or_none()
        if row is None:
            return None
        confirmed = (row.runtime_status == "running" and row.action != "stop"
                     and row.generation == row.applied_generation and row.reported_at is not None)
        return Current(int(row.generation), row.runtime_status, row.image_version, row.config,
                       row.region, row.source_core_id, confirmed)

    async def public_status(self, node):
        fields = node_agent_xray_desired.c
        query = select(fields.generation, fields.action, fields.image_version, fields.region, fields.source_core_id,
                       fields.applied_generation, fields.runtime_status, fields.last_error, fields.reported_at).where(
            fields.node_uuid == node)
        row = (await self.db.execute(query)).mappings().one_or_none()
        return dict(row) if row is not None else None

    async def write_and_commit(self, node, queued, *, expected_generation):
        if await self.db.scalar(select(power_in_flight("xray", node, expected_generation))):
            raise StateConflict("Core power change in progress")
        if await switching(self.db, node):
            raise StateConflict("Core switch in progress")
        if queued.action != "stop" and not await core_slot_available(self.db, node, starting_xray=True):
            raise StateConflict("Stop BlazeCore and wait for confirmation before starting Xray")
        values = {
            "generation": queued.generation, "action": queued.action, "image_version": queued.image,
            "config": queued.config, "region": queued.region,
            "source_core_id": queued.source if isinstance(queued.source, int) else None,
            "runtime_status": "pending", "last_error": None, "updated_at": datetime.now(UTC),
        }
        changed = (await insert_initial(self.db, node, values) if expected_generation is None
                   else await compare_write(self.db, node, expected_generation, values))
        if not changed:
            await self.db.rollback()
            return False
        await bind_document(self.db, node, queued)
        await self.db.commit()
        return True


class SQLProfileGuard:
    def __init__(
        self,
        db: AsyncSession,
        validate_deploy: Callable[[str | None, dict], str | None],
        *,
        read_saved: Callable[[AsyncSession, int], Awaitable[tuple[CoreConfig, dict]]],
        hydrate_saved: Callable[[AsyncSession, int, dict], Awaitable[dict]],
    ):
        self.db, self.validate_deploy = db, validate_deploy
        self.read_saved, self.hydrate_saved = read_saved, hydrate_saved

    async def raw(self, node, config):
        from app.tls_material.adapters.xray import certificate_ids

        if PROTECTED_FIELDS in config:
            raise InvalidConfiguration("Protected fields require a saved document")
        if certificate_ids(config):
            raise InvalidConfiguration("TLS presets require a saved Core configuration")
        tags = await managed_inbound_tags(self.db, node)
        try:
            validate_managed_inbound_baseline(config, tags)
        except ManagedSubscriptionError as exc:
            raise StateConflict(str(exc)) from exc

    async def saved(self, request):
        if isinstance(request.core, str):
            return await shared_profile(self.db, request, self.validate_deploy)
        try:
            # Keep the refreshed ORM row referenced while building the public profile.
            locked = await lock_core_config_for_projection(self.db, request.core, shared=True)
            if locked is None:
                raise ValueError("Saved Xray Core Editor profile not found")
            core, public = await self.read_saved(self.db, locked.id)
            validate_managed_inbound_baseline(public, await managed_inbound_tags(self.db, request.node))
            image = self.validate_deploy(request.image, public)
            # Validate the protected template, then discard the hydrated private projection.
            await self.hydrate_saved(self.db, core.id, public)
        except ValidationError as exc:
            raise InvalidConfiguration("Saved Xray Core Editor profile failed validation") from exc
        except (ValueError, CorePresetError) as exc:
            raise InvalidConfiguration(str(exc)) from exc
        return SavedProfile(core.id, core.name, public, image)


class SQLAgentExchange:
    """SQL for direct Agent exchange and authenticated binary materialization."""

    def __init__(
        self,
        db: AsyncSession,
        *,
        hydrate_desired: Callable[[AsyncSession, str, dict], Awaitable[dict | None]],
    ):
        self.db = db
        self.hydrate_desired = hydrate_desired

    async def desired(self, node):
        fields = node_agent_xray_desired.c
        query = select(fields.generation, fields.applied_generation, fields.action, fields.image_version,
                       fields.region, fields.source_core_id, fields.config, fields.release_install_operation_id,
                       fields.release_install_image).where(fields.node_uuid == node, fields.runtime_status != "disabled")
        row = (await self.db.execute(query)).one_or_none()
        if row is not None and (row.release_install_operation_id or row.release_install_image):
            raise StateConflict("Xray official release requires negotiated binary control")
        return AgentDesired(*row[:7]) if row is not None else None

    async def compose_config(self, node, desired):
        return await self.hydrate_desired(self.db, node, {
            "config": desired.saved_config, "source_core_id": desired.source_core,
        })

    async def lock(self):
        await begin_immediate_if_sqlite(self.db)

    async def previous_report(self, node):
        fields = node_agent_xray_desired.c
        query = select(fields.generation, fields.applied_generation, fields.release_install_operation_id,
                       fields.release_install_image, fields.action).where(fields.node_uuid == node, fields.runtime_status != "disabled")
        row = (await self.db.execute(query.with_for_update())).one_or_none()
        if row is not None and (row.release_install_operation_id or row.release_install_image):
            raise StateConflict("Xray official release requires negotiated binary control")
        return (row.generation, row.applied_generation) if row is not None and row.action != "sync_users" else None

    async def record_and_commit(self, report, applied, error):
        values = {"runtime_status": report.status, "last_error": error, "reported_at": datetime.now(UTC)}
        if report.status != "error":
            values["applied_generation"] = applied
        changed = await compare_write(self.db, report.node, report.generation, values)
        if not changed:
            await self.db.rollback()
            return False
        await self.db.commit()
        return True
