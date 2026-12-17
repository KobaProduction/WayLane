import asyncio

from app import notification
from app.db import AsyncSession
from app.db.models import Admin
from app.group_catalog.adapters import SqlGroupCommands, read_groups, read_groups_simple
from app.group_catalog.application import GroupCommands, GroupEditing
from app.group_catalog.domain import (
    GroupAllocationError,
    GroupAssigned,
    GroupDetails,
    GroupDraft,
    GroupEntry,
    GroupMissing,
)
from app.models.group import (
    BulkGroupsActionResponse,
    BulkGroupSelection,
    Group,
    GroupCreate,
    GroupListQuery,
    GroupModify,
    GroupResponse,
    GroupSimpleListQuery,
    GroupsResponse,
    GroupsSimpleResponse,
    RemoveGroupsResponse,
)
from app.operation import BaseOperation
from app.operation.permissions import apply_group_access
from app.subscription_delivery import sync_subscriptions
from app.utils.logger import get_logger

logger = get_logger("group-operation")


class GroupOperation(BaseOperation):
    def _editor(self, db: AsyncSession) -> GroupEditing:
        return GroupEditing(SqlGroupCommands(db, sync_subscriptions), self.check_inbound_tags)

    @staticmethod
    def _view(details: GroupDetails) -> GroupResponse:
        return GroupResponse.model_validate(details)

    @staticmethod
    def _draft(group: Group) -> GroupDraft:
        return GroupDraft(group.name, group.inbound_tags, group.is_disabled)

    @staticmethod
    def _may_read_group(admin: Admin, group_id: int) -> bool:
        allowed = apply_group_access(admin, [group_id])
        return allowed is None or group_id in allowed

    async def _get_group_with_access(self, db: AsyncSession, group_id: int, admin: Admin) -> Group:
        try:
            details = await self._editor(db).get(group_id, accessible=self._may_read_group(admin, group_id))
        except GroupMissing:
            await self.raise_error("Group not found", 404)
            raise
        return self._view(details)

    async def create_group(self, db: AsyncSession, new_group: GroupCreate, admin: Admin) -> Group:
        group = self._view(await self._editor(db).create(self._draft(new_group)))
        asyncio.create_task(notification.create_group(group, admin.username))
        logger.info(f'Group "{group.name}" created by admin "{admin.username}"')
        return group

    async def get_all_groups(self, db: AsyncSession, query: GroupListQuery, admin: Admin) -> GroupsResponse:
        query.ids = apply_group_access(admin, query.ids)
        return await read_groups(db, query)

    async def get_groups_simple(
        self, db: AsyncSession, query: GroupSimpleListQuery, admin: Admin
    ) -> GroupsSimpleResponse:
        query.ids = apply_group_access(admin, query.ids)
        return await read_groups_simple(db, query)

    async def modify_group(self, db: AsyncSession, group_id: int, modified_group: GroupModify, admin: Admin) -> Group:
        try:
            details = await self._editor(db).modify(
                group_id, self._draft(modified_group), accessible=self._may_read_group(admin, group_id)
            )
        except (GroupMissing, GroupAllocationError) as exc:
            await self._report_group_command_error(db, exc)
            raise
        group = self._view(details)
        asyncio.create_task(notification.modify_group(group, admin.username))
        logger.info(f'Group "{group.name}" modified by admin "{admin.username}"')
        return group

    def _commands(self, db: AsyncSession) -> GroupCommands:
        return GroupCommands(SqlGroupCommands(db, sync_subscriptions))

    async def _report_group_command_error(
        self, db: AsyncSession, exc: GroupMissing | GroupAssigned | GroupAllocationError
    ) -> None:
        if isinstance(exc, GroupMissing):
            await self.raise_error("Group not found", 404)
        if isinstance(exc, GroupAssigned):
            await self.raise_error("Cannot delete group assigned to a Core-managed subscription", 409, db=db)
        await self.raise_error(str(exc), 400, db=db)

    async def remove_group(self, db: AsyncSession, group_id: int, admin: Admin) -> None:
        allowed = apply_group_access(admin, [group_id])
        try:
            group = await self._commands(db).delete_one(group_id, accessible=allowed is None or group_id in allowed)
        except (GroupMissing, GroupAssigned, GroupAllocationError) as exc:
            await self._report_group_command_error(db, exc)
            raise
        self._emit_removal(group, admin)

    @staticmethod
    def _emit_removal(group: GroupEntry, admin: Admin) -> None:
        logger.info(f'Group "{group.name}" deleted by admin "{admin.username}"')
        asyncio.create_task(notification.remove_group(group.id, admin.username))

    async def bulk_remove_groups_by_id(
        self, db: AsyncSession, bulk_groups: BulkGroupSelection, admin: Admin
    ) -> RemoveGroupsResponse:
        requested = list(bulk_groups.ids)
        allowed = apply_group_access(admin, requested)
        try:
            groups = await self._commands(db).delete_selected(requested, allowed or [])
        except (GroupMissing, GroupAssigned, GroupAllocationError) as exc:
            await self._report_group_command_error(db, exc)
            raise
        for group in groups:
            self._emit_removal(group, admin)
        return RemoveGroupsResponse(groups=[group.name for group in groups], count=len(groups))

    async def bulk_set_groups_disabled(
        self,
        db: AsyncSession,
        bulk_groups: BulkGroupSelection,
        admin: Admin,
        *,
        is_disabled: bool,
    ) -> BulkGroupsActionResponse:
        requested = list(bulk_groups.ids)
        allowed = apply_group_access(admin, requested)
        store = SqlGroupCommands(db, sync_subscriptions)
        try:
            changed = await GroupCommands(store).set_disabled(requested, allowed or [], is_disabled=is_disabled)
        except (GroupMissing, GroupAllocationError) as exc:
            await self._report_group_command_error(db, exc)
            raise
        for entry in changed:
            group = GroupResponse.model_validate(store.rows[entry.id])
            asyncio.create_task(notification.modify_group(group, admin.username))
            logger.info(
                f'Group "{entry.name}" bulk {"disabled" if is_disabled else "enabled"} by admin "{admin.username}"'
            )
        return BulkGroupsActionResponse(groups=[entry.name for entry in changed], count=len(changed))
