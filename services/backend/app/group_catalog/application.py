from collections.abc import Awaitable, Callable

from app.group_catalog.domain import GroupAssigned, GroupDetails, GroupDraft, GroupEntry, GroupMissing
from app.group_catalog.ports import GroupCommandStore, GroupEditingStore, GroupReconciliation


class GroupCommands:
    def __init__(self, store: GroupCommandStore) -> None:
        self.store = store

    async def _selected(self, requested_ids: list[int], visible_ids: list[int]) -> list[GroupEntry]:
        groups = await self.store.selected(visible_ids)
        if not set(requested_ids).issubset({group.id for group in groups}):
            raise GroupMissing
        return groups

    async def delete_one(self, group_id: int, *, accessible: bool) -> GroupEntry:
        group = await self.store.one(group_id) if accessible else None
        if group is None:
            raise GroupMissing
        await self._delete([group], reconcile_empty=True)
        return group

    async def delete_selected(self, requested_ids: list[int], visible_ids: list[int]) -> list[GroupEntry]:
        groups = await self._selected(requested_ids, visible_ids)
        await self._delete(groups, reconcile_empty=False)
        return groups

    async def _delete(self, groups: list[GroupEntry], *, reconcile_empty: bool) -> None:
        ids = [group.id for group in groups]
        if ids and await self.store.lock_and_check_assignments(ids):
            raise GroupAssigned
        members = await self.store.member_ids(ids)
        await self.store.delete(ids)
        if members or reconcile_empty:
            await self._reconcile(await self.store.reconcile_members(members))

    async def set_disabled(
        self, requested_ids: list[int], visible_ids: list[int], *, is_disabled: bool
    ) -> list[GroupEntry]:
        groups = await self._selected(requested_ids, visible_ids)
        changes = [group for group in groups if group.is_disabled != is_disabled]
        ids = [group.id for group in changes]
        await self.store.stage_disabled(ids, is_disabled)
        if ids:
            await self._reconcile(await self.store.reconcile_groups(ids))
        return changes

    async def _reconcile(self, batch: GroupReconciliation) -> None:
        await batch.allocate()
        await self.store.commit()
        await batch.publish()


class GroupEditing:
    def __init__(
        self, store: GroupEditingStore, validate_inbounds: Callable[[list[str]], Awaitable[None]]
    ) -> None:
        self.store = store
        self.validate_inbounds = validate_inbounds

    async def _require_visible(self, group_id: int, accessible: bool) -> None:
        if not accessible or await self.store.one(group_id) is None:
            raise GroupMissing

    async def get(self, group_id: int, *, accessible: bool) -> GroupDetails:
        await self._require_visible(group_id, accessible)
        return self.store.details(group_id)

    async def create(self, draft: GroupDraft) -> GroupDetails:
        if draft.inbound_tags is not None:
            await self.validate_inbounds(draft.inbound_tags)
        group_id = await self.store.create(draft)
        return self.store.details(group_id)

    async def modify(self, group_id: int, draft: GroupDraft, *, accessible: bool) -> GroupDetails:
        await self._require_visible(group_id, accessible)
        if draft.inbound_tags is not None:
            await self.validate_inbounds(draft.inbound_tags)
        await self.store.update(group_id, draft)
        batch = await self.store.reconcile_groups([group_id])
        await batch.allocate()
        await self.store.commit()
        await batch.publish()
        return self.store.details(group_id)
