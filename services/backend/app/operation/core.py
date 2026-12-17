import asyncio
from collections.abc import Awaitable
from typing import NamedTuple

from app import notification
from app.core.live_update import node_facing, only_live_parts_changed
from app.core.manager import core_manager
from app.core_deletion.adapters import SqlCoreAssignmentReader
from app.core_deletion.application import CoreDeletionGuard
from app.core_deletion.domain import CoreDeletionProtected, CoreDeletionSelectionIncomplete, CoreStillAssigned
from app.core_mutation.adapters import SqlCoreEditConstraints
from app.core_mutation.application import CoreEditAdmission
from app.core_mutation.domain import CoreEditConflict, CorePresetProjectionRejected
from app.core_wireguard_deployment.adapters import (
    SqlWireGuardSubnetInventory,
    is_wireguard_write_conflict,
    reconcile_wireguard_core_change,
    wireguard_layout,
)
from app.core_wireguard_deployment.application import WireGuardDeployment
from app.core_wireguard_deployment.domain import InterfaceLayout, WireGuardSubnetRejected
from app.db import AsyncSession
from app.db.crud.core import (
    create_core_config,
    get_core_configs,
    get_cores_simple,
    modify_core_config,
    remove_core_config,
    remove_cores,
    reorder_core_configs,
)
from app.db.crud.wireguard import (
    ensure_wireguard_subnet_pools,
    wg_core_interfaces,
)
from app.host_catalog.adapters import refresh_all_hosts_from_store
from app.models.admin import AdminDetails
from app.models.core import (
    BulkCoreSelection,
    CoreCreate,
    CoreListQuery,
    CoreResponse,
    CoreResponseList,
    CoreSimple,
    CoreSimpleListQuery,
    CoresSimpleResponse,
    RemoveCoresResponse,
)
from app.models.reality_scan import RealityScanRequest, RealityScanResult
from app.operation import BaseOperation
from app.utils.logger import get_logger
from app.utils.reality_scan import RealityScanError, scan_reality_target

logger = get_logger("core-operation")
_WIREGUARD_RETRY = "WireGuard range inventory is busy or unavailable; retry the Core change"


class CoreModification(NamedTuple):
    core: CoreResponse
    # Nodes can apply the edit to the running Xray without a restart.
    live_on_nodes: bool


class CoreOperation(BaseOperation):
    async def reorder_cores(self, db: AsyncSession, ordered_ids: list[int], admin: AdminDetails) -> None:
        """Persist a core configuration order requested by an administrator."""
        if not await reorder_core_configs(db, ordered_ids):
            await self.raise_error(message="Core not found", code=404, db=db)
        logger.info('Core configs reordered by admin "%s"', admin.username)

    async def _refresh_hosts_from_db(self, db: AsyncSession) -> None:
        await refresh_all_hosts_from_store(db)

    async def _validate_wireguard_subnet(
        self, db: AsyncSession, layout: InterfaceLayout, *, exclude_core_id: int | None,
    ) -> None:
        try:
            await WireGuardDeployment(SqlWireGuardSubnetInventory(db)).validate(layout, exclude_core_id=exclude_core_id)
        except WireGuardSubnetRejected as exc:
            await self.raise_error(message=str(exc), code=400, db=db)
        except Exception as exc:
            if not is_wireguard_write_conflict(exc):
                raise
            await self.raise_error(message=_WIREGUARD_RETRY, code=409, db=db)

    async def _ensure_wireguard_pools(self, db: AsyncSession) -> None:
        """Create pool rows for WG namespaces without scanning users (O(subnets))."""
        await ensure_wireguard_subnet_pools(db)
        await db.commit()

    async def _reconcile_wireguard(self, db: AsyncSession) -> None:
        """Fix pool rows and user peer IPs after a WG core change, then resync changed users."""
        await reconcile_wireguard_core_change(db)

    async def scan_reality_target(self, request: RealityScanRequest) -> RealityScanResult:
        try:
            result = await scan_reality_target(target=request.target, timeout=request.timeout)
        except RealityScanError as e:
            await self.raise_error(message=str(e), code=400)
        except Exception as e:
            logger.warning("reality scan failed for %r: %s", request.target, e)
            await self.raise_error(message=f"Reality scan failed: {e}", code=502)
        return RealityScanResult.model_validate(result)

    async def create_core(self, db: AsyncSession, new_core: CoreCreate, admin: AdminDetails) -> CoreResponse:
        try:
            validated_core = core_manager.validate_core(
                new_core.config,
                new_core.exclude_inbound_tags,
                new_core.fallbacks_inbound_tags,
                new_core.type,
            )
        except Exception as e:
            await self.raise_error(message=e, code=400, db=db)
        layout = wireguard_layout(new_core)
        await self._validate_wireguard_subnet(db, layout, exclude_core_id=None)
        try:
            if layout:
                db_core = await create_core_config(db, new_core, inventory_write_started=True)
            else:
                db_core = await create_core_config(db, new_core)
        except Exception as exc:
            if layout and is_wireguard_write_conflict(exc):
                await self.raise_error(message=_WIREGUARD_RETRY, code=409, db=db)
            logger.warning("Core configuration persistence failed (%s)", type(exc).__name__)
            await self.raise_error(message="Core configuration could not be saved", code=400, db=db)

        await core_manager.update_core(db_core, validated_core)
        logger.info(f'Core config "{db_core.id}" created by admin "{admin.username}"')

        core = CoreResponse.model_validate(db_core)
        asyncio.create_task(notification.create_core(core, admin.username))

        if wg_core_interfaces(new_core):
            await self._ensure_wireguard_pools(db)
        await self._refresh_hosts_from_db(db)

        return core

    async def get_all_cores(self, db: AsyncSession, query: CoreListQuery) -> CoreResponseList:
        db_cores, count = await get_core_configs(db, query)
        return CoreResponseList(cores=db_cores, count=count)

    async def get_cores_simple(self, db: AsyncSession, query: CoreSimpleListQuery) -> CoresSimpleResponse:
        """Get lightweight core list with only id and name"""
        rows, total = await get_cores_simple(db=db, query=query)

        cores = [CoreSimple(id=row[0], name=row[1], type=row[2]) for row in rows]

        return CoresSimpleResponse(cores=cores, total=total)

    async def modify_core(
        self, db: AsyncSession, core_id: int, modified_core: CoreCreate, admin: AdminDetails
    ) -> CoreModification:
        db_core = await self.get_validated_core_config(db, core_id)
        was_wg = bool(wg_core_interfaces(db_core))
        try:
            config = await CoreEditAdmission(SqlCoreEditConstraints(db)).prepare(
                core_id, db_core.type, modified_core.type, modified_core.config
            )
        except CorePresetProjectionRejected as exc:
            await self.raise_error(message=str(exc), code=422, db=db)
        except CoreEditConflict as exc:
            await self.raise_error(message=str(exc), code=409, db=db)
        if config is not modified_core.config:
            modified_core = modified_core.model_copy(update={"config": config})
        # What nodes run now, read before update_core replaces it.
        before = node_facing(await core_manager.get_core(db_core.id))
        try:
            validated_core = core_manager.validate_core(
                modified_core.config,
                modified_core.exclude_inbound_tags,
                modified_core.fallbacks_inbound_tags,
                modified_core.type,
            )
        except Exception as e:
            await self.raise_error(message=e, code=400, db=db)
        layout = wireguard_layout(modified_core, stored=db_core)
        await self._validate_wireguard_subnet(db, layout, exclude_core_id=db_core.id)
        from app.db.crud.core import CoreRevisionConflict

        try:
            db_core = await modify_core_config(db, db_core, modified_core)
        except CoreRevisionConflict:
            await self.raise_error(message="Core configuration changed; reload before saving", code=409, db=db)
        except Exception as exc:
            if layout and is_wireguard_write_conflict(exc):
                await self.raise_error(message=_WIREGUARD_RETRY, code=409, db=db)
            logger.warning("Core configuration persistence failed (%s)", type(exc).__name__)
            await self.raise_error(message="Core configuration could not be saved", code=400, db=db)

        await core_manager.update_core(db_core, validated_core)

        logger.info(f'Core config "{db_core.name}" modified by admin "{admin.username}"')

        core = CoreResponse.model_validate(db_core)
        asyncio.create_task(notification.modify_core(core, admin.username))

        if was_wg or wg_core_interfaces(modified_core):
            await self._reconcile_wireguard(db)
        await self._refresh_hosts_from_db(db)

        return CoreModification(core, only_live_parts_changed(before, node_facing(validated_core)))

    async def _check_delete_admission(self, db: AsyncSession, admission: Awaitable[None]) -> None:
        try:
            await admission
        except CoreDeletionSelectionIncomplete as exc:
            await self.raise_error(str(exc), 404)
        except CoreDeletionProtected as exc:
            await self.raise_error(str(exc), 403)
        except CoreStillAssigned as exc:
            await self.raise_error(str(exc), 409, db=db)

    async def delete_core(self, db: AsyncSession, core_id: int, admin: AdminDetails) -> None:
        guard = CoreDeletionGuard(SqlCoreAssignmentReader(db))
        await self._check_delete_admission(db, guard.admit_single(core_id))
        db_core = await self.get_validated_core_config(db, core_id)
        was_wg = bool(wg_core_interfaces(db_core))

        await remove_core_config(db, db_core)
        await core_manager.remove_core(db_core.id)

        asyncio.create_task(notification.remove_core(db_core.id, admin.username))

        logger.info(f'core config "{db_core.name}" deleted by admin "{admin.username}"')

        if was_wg:
            await self._reconcile_wireguard(db)
        await self._refresh_hosts_from_db(db)

    async def bulk_remove_cores(
        self, db: AsyncSession, bulk_cores: BulkCoreSelection, admin: AdminDetails
    ) -> RemoveCoresResponse:
        """Remove multiple cores by ID"""
        ids_list = list(bulk_cores.ids)
        db_cores_list, _ = await get_core_configs(db, CoreListQuery(ids=ids_list, limit=len(ids_list)))

        core_ids = [c.id for c in db_cores_list]
        guard = CoreDeletionGuard(SqlCoreAssignmentReader(db))
        await self._check_delete_admission(db, guard.admit_bulk(ids_list, core_ids))
        core_names = [c.name for c in db_cores_list]
        any_wg = any(wg_core_interfaces(c) for c in db_cores_list)

        # Batch delete using CRUD function
        await remove_cores(db, core_ids)

        # Remove from core manager and notify
        for core_id, core_name in zip(core_ids, core_names):
            await core_manager.remove_core(core_id)
            asyncio.create_task(notification.remove_core(core_id, admin.username))
            logger.info(f'core config "{core_name}" deleted by admin "{admin.username}"')

        if any_wg:
            await self._reconcile_wireguard(db)
        await self._refresh_hosts_from_db(db)

        return RemoveCoresResponse(cores=core_names, count=len(db_cores_list))
