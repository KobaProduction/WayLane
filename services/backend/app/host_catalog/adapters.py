import asyncio
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field

from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError

from app.db import AsyncSession
from app.db.base import begin_immediate_if_sqlite
from app.db.crud.client_template import get_client_template_by_id
from app.db.crud.host import (
    create_host,
    get_host_by_id,
    get_hosts,
    modify_host,
    modify_hosts,
    remove_host,
    remove_hosts,
)
from app.db.host_balancer import host_balancers
from app.db.models import ProxyHost
from app.host_catalog.domain import (
    HostBalancerConflict,
    HostBalancerDetails,
    HostBalancerDraft,
    HostChange,
    HostDraft,
    HostEditRejected,
    HostEnabledState,
    HostEntry,
    HostMissing,
)
from app.host_rendering.adapters.runtime import host_manager
from app.models.client_template import ClientTemplateType
from app.models.host import BaseHost, CreateHost, HostListQuery
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger

logger = get_logger("host-operation")


def download_host_id(host: BaseHost | ProxyHost) -> int | None:
    settings = host.transport_settings
    if isinstance(settings, dict):
        return (settings.get("xhttp_settings") or {}).get("download_settings")
    return settings.xhttp_settings.download_settings if settings and settings.xhttp_settings else None


def _reference(host: ProxyHost) -> HostEntry:
    return HostEntry(host.id, host.remark, download_host_id(host))


@dataclass(frozen=True, slots=True)
class HostInputSnapshot:
    _input: CreateHost = field(repr=False)

    def clone(self) -> CreateHost:
        return self._input.model_copy(deep=True)


def _draft_facts(host: CreateHost) -> tuple[int | None, str | None, int | None, int | None]:
    template = host.subscription_templates.xray if host.subscription_templates else None
    return host.id, host.inbound_tag, template, download_host_id(host)


def draft_from_input(host: CreateHost) -> HostDraft[HostInputSnapshot]:
    saved = host.model_copy(deep=True)
    return HostDraft(*_draft_facts(saved), HostInputSnapshot(saved))


def _checked_input(draft: HostDraft[HostInputSnapshot]) -> CreateHost:
    saved = draft.persistence.clone()
    if _draft_facts(saved) != (draft.id, draft.inbound_tag, draft.template_id, draft.download_host_id):
        raise HostEditRejected("Host draft changed after validation")
    return saved


async def refresh_all_hosts_from_store(db: AsyncSession) -> list[ProxyHost]:
    rows = await get_hosts(db=db)
    await host_manager.add_hosts(db, rows)
    return rows


async def read_hosts(db: AsyncSession, query: HostListQuery) -> list[BaseHost]:
    return [BaseHost.model_validate(host) for host in await get_hosts(db=db, query=query)]


async def read_host(db: AsyncSession, host_id: int) -> BaseHost | None:
    row = await get_host_by_id(db, host_id)
    return BaseHost.model_validate(row) if row is not None else None


async def _selected_hosts(db: AsyncSession, ids: list[int]) -> list[ProxyHost]:
    return await get_hosts(db, HostListQuery(ids=ids, limit=len(ids)))


class SqlHostDeletion:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.rows: dict[int, ProxyHost] = {}

    async def one(self, host_id: int) -> HostEntry | None:
        row = await get_host_by_id(self.db, host_id)
        if row is None:
            return None
        self.rows[row.id] = row
        return HostEntry(row.id, row.remark, None)

    async def selected(self, ids: list[int]) -> list[HostEntry]:
        rows = await _selected_hosts(self.db, ids)
        self.rows = {row.id: row for row in rows}
        return [HostEntry(row.id, row.remark, None) for row in rows]

    async def survivors(self, excluded_ids: set[int]) -> list[HostEntry]:
        return [_reference(row) for row in await get_hosts(db=self.db) if row.id not in excluded_ids]

    async def balancer_names(self, member_ids: set[int]) -> list[str]:
        rows = (await self.db.execute(select(host_balancers.c.name, host_balancers.c.host_ids))).all()
        return [name for name, members in rows if member_ids.intersection(members)]

    async def delete_one(self, host_id: int) -> None:
        await remove_host(self.db, self.rows[host_id])

    async def delete_many(self, ids: list[int]) -> None:
        await remove_hosts(self.db, ids)


class SqlHostEditing:
    def __init__(
        self,
        db: AsyncSession,
        check_inbounds: Callable[[list[str | None]], Awaitable[None]],
    ) -> None:
        self.db = db
        self.validate_inbounds = check_inbounds
        self._existing: dict[int, ProxyHost] = {}
        self._saved: ProxyHost | None = None

    def row_for_effects(self, host_id: int) -> ProxyHost:
        assert self._saved is not None and self._saved.id == host_id
        return self._saved

    async def xray_template_eligibility(self, template_id: int) -> bool | None:
        template = await get_client_template_by_id(self.db, template_id)
        if template is None:
            return None
        return template.template_type == ClientTemplateType.xray_subscription.value

    async def lookup_reference(self, host_id: int) -> HostEntry | None:
        host = await get_host_by_id(self.db, host_id)
        return _reference(host) if host is not None else None

    async def prepare_batch(self) -> set[int]:
        self._existing = {host.id: host for host in await get_hosts(db=self.db)}
        return set(self._existing)

    def batch_reference(self, host_id: int) -> HostEntry | None:
        row = self._existing.get(host_id)
        return _reference(row) if row is not None else None

    def batch_survivors(self, changing_ids: set[int]) -> list[HostEntry]:
        return [_reference(row) for row in self._existing.values() if row.id not in changing_ids]

    async def create(self, draft: HostDraft[HostInputSnapshot]) -> int:
        self._saved = await create_host(self.db, _checked_input(draft))
        return self._saved.id

    async def update(self, host_id: int, draft: HostDraft[HostInputSnapshot]) -> None:
        host = await get_host_by_id(self.db, host_id)
        if host is None:
            raise HostMissing
        self._saved = await modify_host(db=self.db, db_host=host, modified_host=_checked_input(draft))

    async def save_batch(self, drafts: list[HostDraft[HostInputSnapshot]]) -> None:
        await modify_hosts(self.db, [_checked_input(draft) for draft in drafts], list(self._existing.values()))

    async def rollback(self) -> None:
        await self.db.rollback()

class SqlHostStatus:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.rows: dict[int, ProxyHost] = {}

    async def selected_states(self, ids: list[int]) -> list[HostEnabledState]:
        rows = await _selected_hosts(self.db, ids)
        self.rows = {row.id: row for row in rows}
        return [HostEnabledState(row.id, row.is_disabled) for row in rows]

    def stage_disabled(self, ids: list[int], is_disabled: bool) -> None:
        for host_id in ids:
            self.rows[host_id].is_disabled = is_disabled

    async def commit(self) -> None:
        await self.db.commit()

    async def refresh_rows(self, ids: list[int]) -> None:
        for host_id in ids:
            await self.db.refresh(self.rows[host_id])


class RuntimeHostWrites:
    def __init__(self, db: AsyncSession, admin_name: str, lookup: Callable[[int], ProxyHost]) -> None:
        self.db = db
        self.admin_name = admin_name
        self.lookup = lookup
        self.views: dict[int, BaseHost] = {}
        self._batch: list[ProxyHost] = []

    def batch_views(self) -> list[BaseHost]:
        return [BaseHost.model_validate(row) for row in self._batch]

    def announce(self, change: HostChange, ids: list[int]) -> None:
        if change is HostChange.BATCH_MODIFIED:
            logger.info(f'Host\'s has been modified by admin "{self.admin_name}"')
            asyncio.create_task(notification.modify_hosts(self.admin_name))
            return
        for host_id in ids:
            self._announce_one(change, host_id)

    def _announce_one(self, change: HostChange, host_id: int) -> None:
        if change in (HostChange.ENABLED, HostChange.DISABLED):
            view = BaseHost.model_validate(self.lookup(host_id))
            asyncio.create_task(notification.modify_host(view, self.admin_name))
            logger.info(f'Host "{host_id}" bulk {change.value} by admin "{self.admin_name}"')
            return
        captions = {
            HostChange.CREATED: "added",
            HostChange.MODIFIED: "modified",
            HostChange.REMOVED: "deleted",
        }
        logger.info(f'Host "{host_id}" {captions[change]} by admin "{self.admin_name}"')
        view = BaseHost.model_validate(self.lookup(host_id))
        self.views[host_id] = view
        if change is HostChange.CREATED:
            task = notification.create_host(view, self.admin_name)
        elif change is HostChange.MODIFIED:
            task = notification.modify_host(view, self.admin_name)
        else:
            task = notification.remove_host(view, self.admin_name)
        asyncio.create_task(task)

    async def refresh_cache(self, change: HostChange, ids: list[int]) -> None:
        if change is HostChange.BATCH_MODIFIED:
            self._batch = await refresh_all_hosts_from_store(self.db)
            return
        if change is HostChange.REMOVED:
            for host_id in ids:
                await host_manager.remove_host(host_id)
            return
        if change is HostChange.CREATED:
            await host_manager.add_host(self.db, self.lookup(ids[0]))
            return
        await self._refresh_changed_and_dependents(change, ids)

    async def _refresh_changed_and_dependents(self, change: HostChange, ids: list[int]) -> None:
        changed = set(ids)
        rows = [self.lookup(host_id) for host_id in ids]
        all_hosts = await get_hosts(db=self.db)
        # A parent embeds its xHTTP download host, so the same cache refresh must include it.
        dependents = [
            row for row in all_hosts
            if (change is HostChange.MODIFIED or row.id not in changed) and download_host_id(row) in changed
        ]
        await host_manager.add_hosts(self.db, [*rows, *dependents])


def _balancer_values(draft: HostBalancerDraft) -> dict[str, object]:
    return {
        "name": draft.name,
        "host_ids": list(draft.host_ids),
        "strategy": draft.strategy,
        "probe_interval": draft.probe_interval,
        "hide_members": draft.hide_members,
        "is_disabled": draft.is_disabled,
    }


def _balancer_details(row: Mapping) -> HostBalancerDetails:
    return HostBalancerDetails(
        row["id"],
        HostBalancerDraft(
            row["name"], tuple(row["host_ids"]), row["strategy"], row["probe_interval"],
            row["hide_members"], row["is_disabled"],
        ),
    )


async def read_balancers(db: AsyncSession) -> list[HostBalancerDetails]:
    result = await db.execute(select(host_balancers).order_by(host_balancers.c.id))
    return [_balancer_details(row) for row in result.mappings().all()]


class SqlHostBalancerStore:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def existing_hosts(self, ids: tuple[int, ...]) -> set[int]:
        return set((await self.db.scalars(select(ProxyHost.id).where(ProxyHost.id.in_(ids)))).all())

    async def insert(self, draft: HostBalancerDraft) -> int:
        try:
            result = await self.db.execute(
                insert(host_balancers).values(**_balancer_values(draft)).returning(host_balancers.c.id)
            )
        except IntegrityError as exc:
            raise HostBalancerConflict from exc
        return result.scalar_one()

    async def update(self, balancer_id: int, draft: HostBalancerDraft) -> bool:
        try:
            result = await self.db.execute(
                update(host_balancers).where(host_balancers.c.id == balancer_id).values(**_balancer_values(draft))
            )
        except IntegrityError as exc:
            raise HostBalancerConflict from exc
        return result.rowcount == 1

    async def delete(self, balancer_id: int) -> bool:
        result = await self.db.execute(delete(host_balancers).where(host_balancers.c.id == balancer_id))
        return result.rowcount == 1

    async def commit(self) -> None:
        try:
            await self.db.commit()
        except IntegrityError as exc:
            raise HostBalancerConflict from exc

    async def rollback(self) -> None:
        await self.db.rollback()


class SqlHostPriorityOrder:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        self.rows: dict[int, ProxyHost] = {}

    async def lock_priorities(self) -> dict[int, int]:
        await begin_immediate_if_sqlite(self.db)
        statement = select(ProxyHost).order_by(ProxyHost.id).with_for_update().execution_options(populate_existing=True)
        self.rows = {host.id: host for host in (await self.db.scalars(statement)).all()}
        return {host.id: host.priority for host in self.rows.values()}

    async def save_priorities(self, changes: dict[int, int]) -> None:
        for host_id, priority in changes.items():
            self.rows[host_id].priority = priority
        await self.db.commit()
