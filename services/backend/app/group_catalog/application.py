from collections.abc import Awaitable, Callable

from app.group_catalog.domain import GroupAssigned, GroupDetails, GroupDraft, GroupEntry, GroupMissing, GroupSelection
from app.group_catalog.ports import EditableGroup, GroupCommandStore, GroupEditingStore, GroupReconciliation


class GroupCommands[Snapshot]:
    def __init__(self, store: GroupCommandStore[Snapshot]) -> None:
        self.store = store

    async def _selected(
        self, requested_ids: list[int], visible_ids: list[int],
    ) -> list[GroupSelection[Snapshot]]:
        groups = await self.store.selected(visible_ids)
        if not set(requested_ids).issubset({group.entry.id for group in groups}):
            raise GroupMissing
        return groups

    async def delete_one(self, group_id: int, *, accessible: bool) -> GroupEntry:
        group = await self.store.one(group_id) if accessible else None
        if group is None:
            raise GroupMissing
        await self._delete([group], reconcile_empty=True)
        return group

    async def delete_selected(self, requested_ids: list[int], visible_ids: list[int]) -> list[GroupEntry]:
        groups = [group.entry for group in await self._selected(requested_ids, visible_ids)]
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
    ) -> list[GroupDetails]:
        groups = await self._selected(requested_ids, visible_ids)
        selected = [group for group in groups if group.entry.is_disabled != is_disabled]
        changes = await self.store.stage_disabled(selected, is_disabled)
        ids = [group.entry.id for group in selected]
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

    async def _require_visible(self, group_id: int, accessible: bool) -> EditableGroup:
        group = await self.store.editable(group_id) if accessible else None
        if group is None:
            raise GroupMissing
        return group

    async def get(self, group_id: int, *, accessible: bool) -> GroupDetails:
        group = await self._require_visible(group_id, accessible)
        return group.details()

    async def create(self, draft: GroupDraft) -> GroupDetails:
        if draft.inbound_tags is not None:
            await self.validate_inbounds(draft.inbound_tags)
        return await self.store.create(draft)

    async def modify(self, group_id: int, draft: GroupDraft, *, accessible: bool) -> GroupDetails:
        group = await self._require_visible(group_id, accessible)
        if draft.inbound_tags is not None:
            await self.validate_inbounds(draft.inbound_tags)
        await group.update(draft)
        batch = await self.store.reconcile_groups([group_id])
        await batch.allocate()
        await self.store.commit()
        await batch.publish()
        return group.details()
