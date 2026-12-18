import asyncio
from collections.abc import Awaitable, Callable, Sequence
from uuid import UUID

from sqlalchemy import String, cast, func, select

from app.db import AsyncSession
from app.db.crud.group import (
    create_group,
    get_group,
    get_group_by_id,
    get_group_subscription_uuids,
    get_groups_by_ids,
    get_groups_simple,
    load_group_attrs,
    modify_group,
    remove_groups,
)
from app.db.crud.subscription import get_subscriptions
from app.db.crud.wireguard import sync_users_allocations
from app.db.models import Group, Subscription, subscriptions_groups_association
from app.group_catalog.domain import GroupAllocationError, GroupDetails, GroupDraft, GroupEntry
from app.models.group import (
    GroupCreate,
    GroupListQuery,
    GroupModify,
    GroupResponse,
    GroupSimple,
    GroupSimpleListQuery,
    GroupsResponse,
    GroupsSimpleResponse,
    GroupSubscriptionPage,
)
from app.models.subscription_models import SubscriptionListQuery
from app.notification_delivery.adapters import events as notification
from app.observability.adapters.logging import get_logger

logger = get_logger("group-operation")


async def group_subscription_page(
    db: AsyncSession, group_id: int, *, owner_id: int | None, assigned: bool, search: str, offset: int, limit: int,
) -> GroupSubscriptionPage:
    member = Subscription.groups.any(Group.id == group_id)
    rows = select(Subscription.uuid).where(member if assigned else ~member)
    if owner_id is not None:
        rows = rows.where(Subscription.admin_id == owner_id)
    if term := search.strip():
        normalized = func.replace(func.lower(cast(Subscription.uuid, String)), "-", "")
        rows = rows.where(normalized.contains(term.replace("-", "").lower(), autoescape=True))
    count = (await db.execute(select(func.count()).select_from(rows.subquery()))).scalar_one()
    uuids = (await db.execute(rows.order_by(Subscription.uuid).offset(offset).limit(limit))).scalars().all()
    return GroupSubscriptionPage(uuids=list(uuids), total=count)


async def read_groups(db: AsyncSession, query: GroupListQuery) -> GroupsResponse:
    groups, count = await get_group(db, query)
    return GroupsResponse(groups=groups, total=count)


async def read_groups_simple(db: AsyncSession, query: GroupSimpleListQuery) -> GroupsSimpleResponse:
    rows, count = await get_groups_simple(db, query)
    return GroupsSimpleResponse(groups=[GroupSimple(id=row[0], name=row[1]) for row in rows], total=count)



class SqlGroupReconciliation:
    def __init__(
        self,
        db: AsyncSession,
        members: list[Subscription],
        publish: Callable[[list[Subscription]], Awaitable[None]],
    ) -> None:
        self.db = db
        self.members = members
        self._publish = publish

    async def allocate(self) -> None:
        try:
            await sync_users_allocations(self.db, self.members)
        except ValueError as exc:
            raise GroupAllocationError(str(exc)) from exc

    async def publish(self) -> None:
        await self._publish(self.members)


async def _load_members(db: AsyncSession, query: SubscriptionListQuery) -> list[Subscription]:
    return await get_subscriptions(
        db,
        query=query,
        load_admin_role=True,
        load_usage_logs=False,
        load_group_inbounds=True,
    )


async def load_selected_members(db: AsyncSession, ids: Sequence[UUID]) -> list[Subscription]:
    members: list[Subscription] = []
    # Keep batches below asyncpg's 32767 bind limit without loading memberships twice.
    for start in range(0, len(ids), 10_000):
        members.extend(await _load_members(db, SubscriptionListQuery(uuids=ids[start : start + 10_000])))
    return members


def _details(row: Group) -> GroupDetails:
    return GroupDetails(row.id, row.name, row.inbound_tags, row.is_disabled, row.total_users)


def group_response(details: GroupDetails) -> GroupResponse:
    # Keep the existing API field while using subscription terminology internally.
    return GroupResponse(id=details.id, name=details.name, inbound_tags=details.inbound_tags,
                         is_disabled=details.is_disabled, total_users=details.total_subscriptions)


class SqlEditableGroup:
    def __init__(self, db: AsyncSession, row: Group) -> None:
        self.db = db
        self.row = row

    def details(self) -> GroupDetails:
        return _details(self.row)

    async def update(self, draft: GroupDraft) -> None:
        values = GroupModify(name=draft.name, inbound_tags=draft.inbound_tags, is_disabled=draft.is_disabled)
        self.row = await modify_group(self.db, self.row, values)


class SqlGroupCommands:
    def __init__(
        self, db: AsyncSession, publish: Callable[[list[Subscription]], Awaitable[None]]
    ) -> None:
        self.db = db
        self.publish = publish
        self._selected_rows: dict[int, Group] = {}

    @staticmethod
    def _entry(group: Group) -> GroupEntry:
        return GroupEntry(group.id, group.name, group.is_disabled)

    async def one(self, group_id: int) -> GroupEntry | None:
        row = await get_group_by_id(self.db, group_id)
        return self._entry(row) if row is not None else None

    async def editable(self, group_id: int) -> SqlEditableGroup | None:
        row = await get_group_by_id(self.db, group_id)
        return SqlEditableGroup(self.db, row) if row is not None else None

    async def create(self, draft: GroupDraft) -> GroupDetails:
        values = GroupCreate(name=draft.name, inbound_tags=draft.inbound_tags, is_disabled=draft.is_disabled)
        row = await create_group(self.db, values)
        return _details(row)

    async def selected(self, ids: list[int]) -> list[GroupEntry]:
        rows = await get_groups_by_ids(self.db, ids, load_users=False, load_inbounds=False)
        self._selected_rows = {row.id: row for row in rows}
        return [self._entry(row) for row in rows]

    async def lock_and_check_assignments(self, ids: list[int]) -> bool:
        # Keep deterministic locking before inspecting the same protected membership relation.
        await self.db.execute(
            select(Group.id).where(Group.id.in_(sorted(set(ids)))).order_by(Group.id).with_for_update(of=Group)
        )
        result = await self.db.execute(
            select(Subscription.uuid)
            .join(
                subscriptions_groups_association,
                subscriptions_groups_association.c.subscription_uuid == Subscription.uuid,
            )
            .where(subscriptions_groups_association.c.groups_id.in_(ids))
            .limit(1)
        )
        return result.scalar_one_or_none() is not None

    async def member_ids(self, ids: list[int]) -> Sequence[UUID]:
        return await get_group_subscription_uuids(self.db, ids)

    async def delete(self, ids: list[int]) -> None:
        # Existing CRUD owns the deletion commit, including the ACL cleanup.
        await remove_groups(self.db, ids)

    async def stage_disabled(self, ids: list[int], is_disabled: bool) -> list[GroupDetails]:
        rows = [self._selected_rows[group_id] for group_id in ids]
        for row in rows:
            row.is_disabled = is_disabled
        await self.db.flush()
        for row in rows:
            await self.db.refresh(row)
            await load_group_attrs(self.db, row)
        return [_details(row) for row in rows]

    async def reconcile_members(self, ids: Sequence[UUID]) -> SqlGroupReconciliation:
        return SqlGroupReconciliation(self.db, await load_selected_members(self.db, ids), self.publish)

    async def reconcile_groups(self, ids: list[int]) -> SqlGroupReconciliation:
        members = await _load_members(self.db, SubscriptionListQuery(group_ids=ids))
        return SqlGroupReconciliation(self.db, members, self.publish)

    async def commit(self) -> None:
        await self.db.commit()


def emit_group_creation(group: GroupResponse, username: str) -> None:
    asyncio.create_task(notification.create_group(group, username))
    logger.info(f'Group "{group.name}" created by admin "{username}"')


def emit_group_modification(group: GroupResponse, username: str) -> None:
    asyncio.create_task(notification.modify_group(group, username))
    logger.info(f'Group "{group.name}" modified by admin "{username}"')


def emit_group_removal(group: GroupEntry, username: str) -> None:
    logger.info(f'Group "{group.name}" deleted by admin "{username}"')
    asyncio.create_task(notification.remove_group(group.id, username))


def emit_group_status(group: GroupResponse, username: str, *, disabled: bool) -> None:
    asyncio.create_task(notification.modify_group(group, username))
    logger.info(f'Group "{group.name}" bulk {"disabled" if disabled else "enabled"} by admin "{username}"')
