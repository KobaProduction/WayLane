from collections.abc import Callable, Collection

from app.host_catalog.domain import (
    DownloadHostMissing,
    EmptyHostSelection,
    HostBalancerConflict,
    HostBalancerDetails,
    HostBalancerDraft,
    HostBalancerMembersMissing,
    HostBalancerMissing,
    HostChange,
    HostConfigPreparationFailed,
    HostDraft,
    HostEditRejected,
    HostEntry,
    HostMissing,
    HostOrderConflict,
    HostRenderCandidate,
    HostStillReferenced,
    HostTemplateMissing,
    PreparedHostConfig,
    download_dependents,
)
from app.host_catalog.ports import (
    HostBalancerStore,
    HostConfigSource,
    HostDeletionStore,
    HostEditingStore,
    HostPriorityStore,
    HostStatusStore,
    HostWriteEffects,
)


class HostDeletion:
    def __init__(self, store: HostDeletionStore, effects: HostWriteEffects) -> None:
        self.store = store
        self.effects = effects

    async def delete_one(self, host_id: int) -> HostEntry:
        host = await self.store.one(host_id)
        if host is None:
            raise HostMissing
        await self._check_references({host.id})
        await self.store.delete_one(host.id)
        await self._after_deletion(host.id)
        return host

    async def delete_selected(self, ids: list[int]) -> list[HostEntry]:
        if not ids:
            raise EmptyHostSelection
        selected = await self.store.selected(ids)
        if not set(ids).issubset({host.id for host in selected}):
            raise HostMissing
        found = [host.id for host in selected]
        await self._check_references(set(found))
        await self.store.delete_many(found)
        for host_id in found:
            await self._after_deletion(host_id)
        return selected

    async def _after_deletion(self, host_id: int) -> None:
        self.effects.announce(HostChange.REMOVED, [host_id])
        await self.effects.refresh_cache(HostChange.REMOVED, [host_id])

    async def _check_references(self, ids: set[int]) -> None:
        dependents = download_dependents(await self.store.survivors(ids), ids)
        if dependents:
            names = ", ".join(f'"{host.remark}" (id {host.id})' for host in dependents)
            raise HostStillReferenced(
                f"Host is the xHTTP download host of {names}; remove it from their download settings first"
            )
        balancers = await self.store.balancer_names(ids)
        if balancers:
            raise HostStillReferenced(
                "Host belongs to an Xray balancer: " + ", ".join(balancers) + "; remove it from the balancer first"
            )


class HostEditing[Payload]:
    def __init__(self, store: HostEditingStore[Payload], effects: HostWriteEffects) -> None:
        self.store = store
        self.effects = effects

    async def _validate_reference(
        self,
        child_id: int | None,
        host_id: int | None,
        effective: dict[int, HostDraft[Payload]] | None = None,
    ) -> None:
        if not child_id:
            return
        if host_id and child_id == host_id:
            raise HostEditRejected("download host cannot be the same as the host")
        if effective is None:
            child = await self.store.lookup_reference(child_id)
        else:
            child = effective.get(child_id) or self.store.batch_reference(child_id)
        if child is None:
            raise DownloadHostMissing("download host not found")
        if child.download_host_id:
            raise HostEditRejected("download host cannot have a download host")

    async def _validate_draft(
        self, draft: HostDraft[Payload], host_id: int | None, effective: dict[int, HostDraft[Payload]] | None = None
    ) -> None:
        if draft.template_id is not None:
            eligible = await self.store.xray_template_eligibility(draft.template_id)
            if eligible is None:
                raise HostTemplateMissing
            if not eligible:
                raise HostEditRejected("Selected template must be an Xray subscription template")
        await self._validate_reference(draft.download_host_id, host_id, effective)

    async def create(self, draft: HostDraft[Payload]) -> int:
        await self._validate_draft(draft, None)
        await self.store.validate_inbounds([draft.inbound_tag])
        host_id = await self.store.create(draft)
        await self._after_single_write(HostChange.CREATED, host_id)
        return host_id

    async def modify(self, host_id: int, draft: HostDraft[Payload]) -> None:
        await self._validate_draft(draft, host_id)
        if draft.inbound_tag:
            await self.store.validate_inbounds([draft.inbound_tag])
        await self.store.update(host_id, draft)
        await self._after_single_write(HostChange.MODIFIED, host_id)

    async def _after_single_write(self, change: HostChange, host_id: int) -> None:
        self.effects.announce(change, [host_id])
        await self.effects.refresh_cache(change, [host_id])

    async def modify_batch(self, drafts: list[HostDraft[Payload]]) -> None:
        try:
            await self._save_batch(drafts)
        except Exception:
            await self.store.rollback()
            raise
        # The stored batch is already committed. A cache or delivery failure must not roll it back.
        await self.effects.refresh_cache(HostChange.BATCH_MODIFIED, [])
        self.effects.announce(HostChange.BATCH_MODIFIED, [])

    async def _save_batch(self, drafts: list[HostDraft[Payload]]) -> None:
        ids = [draft.id for draft in drafts if draft.id is not None]
        changing = set(ids)
        existing = await self.store.prepare_batch()
        if len(ids) != len(changing):
            raise HostEditRejected("Duplicate host IDs")
        if not changing.issubset(existing):
            raise HostMissing
        effective = {draft.id: draft for draft in drafts if draft.id is not None and draft.id in existing}
        for draft in drafts:
            await self._validate_draft(draft, draft.id, effective)
        for host in self.store.batch_survivors(changing):
            if host.download_host_id in changing:
                await self._validate_reference(host.download_host_id, host.id, effective)
        await self.store.validate_inbounds(list({draft.inbound_tag for draft in drafts if draft.inbound_tag}))
        await self.store.save_batch(drafts)

class HostConfigPreparation[ConfigT]:
    def __init__(self, source: HostConfigSource[ConfigT]) -> None:
        self.source = source

    async def prepare(
        self, host: HostRenderCandidate, served_inbounds: Collection[str]
    ) -> PreparedHostConfig[ConfigT] | None:
        if host.is_disabled or host.inbound_tag not in served_inbounds:
            return None
        reference = self.source.download_reference()
        downstream = await self._prepare_download(reference, served_inbounds) if reference else None
        # An unusable explicit download host must not inherit the inbound's download settings.
        try:
            config = await self.source.prepare_host(
                downstream, omit_download_settings=bool(reference) and downstream is None
            )
        except HostConfigPreparationFailed:
            return None
        return PreparedHostConfig(config)

    async def _prepare_download(self, reference: int, served_inbounds: Collection[str]) -> ConfigT | None:
        candidate = await self.source.lookup_download(reference)
        if candidate is None or candidate.inbound_tag not in served_inbounds:
            self.source.warn_unavailable_download(reference)
            return None
        if candidate.is_disabled:
            return None
        return await self.source.prepare_download(reference)


class HostStatusChanges:
    def __init__(self, store: HostStatusStore, effects: HostWriteEffects) -> None:
        self.store = store
        self.effects = effects

    async def set_disabled(self, ids: list[int], *, is_disabled: bool) -> list[int]:
        if not ids:
            raise EmptyHostSelection
        selected = await self.store.selected_states(ids)
        if not set(ids).issubset({host.id for host in selected}):
            raise HostMissing
        changed = [host.id for host in selected if host.is_disabled != is_disabled]
        self.store.stage_disabled(changed, is_disabled)
        await self.store.commit()
        await self.store.refresh_rows(changed)
        if changed:
            change = HostChange.DISABLED if is_disabled else HostChange.ENABLED
            await self.effects.refresh_cache(change, changed)
            self.effects.announce(change, changed)
        return changed


class HostBalancerChanges:
    def __init__(self, store: HostBalancerStore, invalidate: Callable[[], None]) -> None:
        self.store = store
        self.invalidate = invalidate

    async def _require_members(self, draft: HostBalancerDraft) -> None:
        if await self.store.existing_hosts(draft.host_ids) != set(draft.host_ids):
            raise HostBalancerMembersMissing

    async def create(self, draft: HostBalancerDraft) -> HostBalancerDetails:
        await self._require_members(draft)
        try:
            balancer_id = await self.store.insert(draft)
            await self.store.commit()
        except HostBalancerConflict:
            await self.store.rollback()
            raise
        self.invalidate()
        return HostBalancerDetails(balancer_id, draft)

    async def update(self, balancer_id: int, draft: HostBalancerDraft) -> HostBalancerDetails:
        await self._require_members(draft)
        try:
            if not await self.store.update(balancer_id, draft):
                await self.store.rollback()
                raise HostBalancerMissing
            await self.store.commit()
        except HostBalancerConflict:
            await self.store.rollback()
            raise
        self.invalidate()
        return HostBalancerDetails(balancer_id, draft)

    async def delete(self, balancer_id: int) -> None:
        if not await self.store.delete(balancer_id):
            await self.store.rollback()
            raise HostBalancerMissing
        await self.store.commit()
        self.invalidate()


async def change_host_order(
    store: HostPriorityStore, effects: HostWriteEffects, expected: dict[int, int], ordered: list[int],
) -> None:
    if len(ordered) != len(expected) or set(ordered) != set(expected):
        raise HostEditRejected("Expected order and requested order must contain the same unique host IDs")
    current = await store.lock_priorities()
    if current != expected:
        raise HostOrderConflict
    changes = {host_id: index for index, host_id in enumerate(ordered) if current[host_id] != index}
    await store.save_priorities(changes)
    if changes:
        await effects.refresh_cache(HostChange.BATCH_MODIFIED, [])
        effects.announce(HostChange.BATCH_MODIFIED, [])
