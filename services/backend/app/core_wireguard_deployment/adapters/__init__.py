from collections.abc import AsyncIterator
from sqlite3 import SQLITE_BUSY, SQLITE_LOCKED
from uuid import UUID

from sqlalchemy import false, func, select, text, update
from sqlalchemy.exc import DBAPIError

from app.core_configs_catalog.adapters.wireguard_inventory import deployed_interfaces
from app.core_wireguard_deployment.application import WireGuardDeployment, WireGuardPeerReconciliation
from app.core_wireguard_deployment.domain import DeployedSubnets, InterfaceLayout, interface_networks
from app.db import AsyncSession
from app.db.crud.subscription import get_subscriptions_by_uuid_batch
from app.db.crud.wireguard import reconcile_wireguard_subnets, retired_wg_addresses, wg_core_interfaces, wg_core_subnets
from app.db.models import CoreConfig, CoreType
from app.models.core import CoreCreate
from app.subscription.adapters.delivery_runtime import sync_subscriptions


class WireGuardInventoryConflict(Exception):
    """The database could not safely admit a range on this transaction."""


def is_wireguard_write_conflict(error: BaseException) -> bool:
    if isinstance(error, WireGuardInventoryConflict):
        return True
    if not isinstance(error, DBAPIError):
        return False
    original = error.orig
    if (getattr(original, "sqlstate", None) or getattr(original, "pgcode", None)) in {"55P03", "40001", "40P01"}:
        return True
    sqlite_code = getattr(original, "sqlite_errorcode", None)
    if sqlite_code is not None and (sqlite_code & 255) in {SQLITE_BUSY, SQLITE_LOCKED}:
        return True
    first = original.args[0] if original.args else None
    return isinstance(first, int) and first in {1205, 1213, 3572}


def wireguard_layout(
    core: CoreConfig | CoreCreate, *, stored: CoreConfig | None = None,
) -> InterfaceLayout:
    if isinstance(core, CoreCreate) and stored is not None:
        # The actual update excludes None; validate that same persisted projection.
        core = core.model_copy(update={
            field: getattr(stored, field)
            for field in ("type", "exclude_inbound_tags", "fallbacks_inbound_tags")
            if getattr(core, field) is None
        })
    return tuple(tuple(wg_core_subnets(interface)) for interface in wg_core_interfaces(core))


async def _bound_postgres_lock_wait(db: AsyncSession) -> None:
    connection = await db.connection()
    if await connection.get_isolation_level() != "READ COMMITTED":
        # A waiting transaction with an older snapshot cannot safely inspect newly inserted ranges.
        raise WireGuardInventoryConflict
    configured = await db.scalar(text("SELECT setting::integer FROM pg_settings WHERE name = 'lock_timeout'"))
    if configured is None:
        raise WireGuardInventoryConflict
    if configured == 0 or configured > 3000:
        await db.execute(select(func.set_config("lock_timeout", "3000ms", True)))


class SqlWireGuardSubnetInventory:
    def __init__(self, db: AsyncSession, *, exclude_node: str | None = None) -> None:
        self.db = db
        self.exclude_node = exclude_node

    async def lock(self) -> None:
        await self._lock_inventory(self.db.get_bind().dialect.name)

    async def _lock_inventory(self, dialect: str) -> None:
        if dialect == "sqlite":
            # Zero rows change, but this promotes the current transaction to a writer.
            # Do not rollback authorization/admission reads and begin again.
            table = CoreConfig.__table__
            await self.db.execute(update(table).where(false()).values(id=table.c.id))
            return
        if dialect == "postgresql":
            await _bound_postgres_lock_wait(self.db)
        elif dialect not in {"mysql", "mariadb"}:
            raise WireGuardInventoryConflict

        # The Core-table migration seeds the protected default Core (id 1). Lock
        # only its PK first, even if the request edits a different Core.
        owner = await self.db.scalar(select(CoreConfig.id).where(CoreConfig.id == 1).with_for_update())
        if owner is None:
            raise WireGuardInventoryConflict

    async def deployed(self, *, exclude_core_id: int | None) -> AsyncIterator[DeployedSubnets]:
        dialect = self.db.get_bind().dialect.name
        await self.lock()
        for listener in await deployed_interfaces(self.db, reserve=True):
            if listener["node"] != self.exclude_node:
                yield DeployedSubnets(listener["interface_name"], tuple(interface_networks(listener["address"])))
        query = select(CoreConfig).order_by(CoreConfig.id)
        if exclude_core_id is not None:
            # Do not refresh the edited ORM row and accidentally advance the editor's CAS revision.
            query = query.where(CoreConfig.id != exclude_core_id)
        if dialect in {"mysql", "mariadb"}:
            # Locking read is current even if prior authentication established a repeatable-read snapshot.
            query = query.with_for_update(read=True)
        for core in (await self.db.scalars(query.execution_options(populate_existing=True))).all():
            networks = self._occupied_ranges(core)
            if networks:
                yield DeployedSubnets(core.name, networks)

    @staticmethod
    def _occupied_ranges(core: CoreConfig):
        if core.type == CoreType.wg:
            # Keep historical ranges reserved for overlap checks without rendering or granting them.
            return tuple(interface_networks(retired_wg_addresses(core.config)))
        return tuple(network for interface in wireguard_layout(core) for network in interface)


async def validate_native_ranges(db: AsyncSession, node: str, entries: list[dict]) -> None:
    layout = tuple(tuple(interface_networks(protocol.get("addresses"))) for entry in entries
                   if isinstance(protocol := entry.get("protocol"), dict)
                   and protocol.get("type") == "wireguard" and "peer_client_chain" not in protocol)
    inventory = SqlWireGuardSubnetInventory(db, exclude_node=node)
    await WireGuardDeployment(inventory).validate(layout, exclude_core_id=None)


class _SqlWireGuardPeerChanges:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def reconcile_changed_ids(self) -> list[UUID]:
        return await reconcile_wireguard_subnets(self.db)

    async def commit(self) -> None:
        await self.db.commit()


class _RuntimeWireGuardSubscriptions:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def refresh(self, changed_ids: list[UUID]) -> None:
        users = await get_subscriptions_by_uuid_batch(self.db, changed_ids, load_admin_role=True)
        await sync_subscriptions(users)


async def reconcile_wireguard_core_change(db: AsyncSession) -> None:
    await WireGuardPeerReconciliation(_SqlWireGuardPeerChanges(db), _RuntimeWireGuardSubscriptions(db)).execute()
