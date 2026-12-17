from app.db import AsyncSession
from app.host_catalog.adapters import (
    RuntimeHostWrites,
    SqlHostDeletion,
    SqlHostEditing,
    SqlHostStatus,
    draft_from_input,
    read_host,
    read_hosts,
)
from app.host_catalog.application import HostDeletion, HostEditing, HostStatusChanges
from app.host_catalog.domain import (
    DownloadHostMissing,
    EmptyHostSelection,
    HostEditRejected,
    HostMissing,
    HostStillReferenced,
    HostTemplateMissing,
)
from app.models.admin import AdminDetails
from app.models.host import (
    BaseHost,
    BulkHostsActionResponse,
    BulkHostSelection,
    CreateHost,
    HostListQuery,
    RemoveHostsResponse,
)
from app.operation import BaseOperation


class HostOperation(BaseOperation):
    async def get_host(self, db: AsyncSession, host_id: int) -> BaseHost:
        view = await read_host(db, host_id)
        if view is None:
            await self.raise_error("Host not found", 404)
        assert view is not None
        return view

    async def get_hosts(self, db: AsyncSession, query: HostListQuery) -> list[BaseHost]:
        return await read_hosts(db, query)

    def _editing(
        self, db: AsyncSession, inputs: list[CreateHost], admin: AdminDetails
    ) -> tuple[HostEditing, RuntimeHostWrites]:
        store = SqlHostEditing(db, inputs, self.check_host_inbound_tags)
        effects = RuntimeHostWrites(db, admin.username, store.row_for_effects)
        return HostEditing(store, effects), effects

    async def _report_host_edit_error(
        self, db: AsyncSession, exc: HostEditRejected | DownloadHostMissing | HostMissing | HostTemplateMissing
    ) -> None:
        if isinstance(exc, HostMissing):
            await self.raise_error("Host not found", 404)
        if isinstance(exc, HostTemplateMissing):
            await self.raise_error("Client template not found", 404)
        code = 404 if isinstance(exc, DownloadHostMissing) else 400
        await self.raise_error(str(exc), code, db=db)

    async def create_host(self, db: AsyncSession, new_host: CreateHost, admin: AdminDetails) -> BaseHost:
        editor, effects = self._editing(db, [new_host], admin)
        try:
            host_id = await editor.create(draft_from_input(new_host))
        except (HostEditRejected, DownloadHostMissing, HostMissing, HostTemplateMissing) as exc:
            await self._report_host_edit_error(db, exc)
            raise
        return effects.views[host_id]

    async def modify_host(
        self, db: AsyncSession, host_id: int, modified_host: CreateHost, admin: AdminDetails
    ) -> BaseHost:
        editor, effects = self._editing(db, [modified_host], admin)
        try:
            await editor.modify(host_id, draft_from_input(modified_host))
        except (HostEditRejected, DownloadHostMissing, HostMissing, HostTemplateMissing) as exc:
            await self._report_host_edit_error(db, exc)
            raise
        return effects.views[host_id]

    async def modify_hosts(
        self, db: AsyncSession, modified_hosts: list[CreateHost], admin: AdminDetails
    ) -> list[BaseHost]:
        editor, effects = self._editing(db, modified_hosts, admin)
        try:
            drafts = [draft_from_input(host) for host in modified_hosts]
        except Exception:
            await db.rollback()
            raise
        try:
            await editor.modify_batch(drafts)
        except (HostEditRejected, DownloadHostMissing, HostMissing, HostTemplateMissing) as exc:
            await self._report_host_edit_error(db, exc)
            raise
        return effects.batch_views()

    async def _report_host_selection_error(self, exc: EmptyHostSelection | HostMissing) -> None:
        if isinstance(exc, EmptyHostSelection):
            await self.raise_error("Host selection cannot be empty", 400)
        await self.raise_error("Host not found", 404)

    def _deletion(self, db: AsyncSession, admin: AdminDetails) -> HostDeletion:
        store = SqlHostDeletion(db)
        return HostDeletion(store, RuntimeHostWrites(db, admin.username, lambda host_id: store.rows[host_id]))

    async def remove_host(self, db: AsyncSession, host_id: int, admin: AdminDetails) -> None:
        try:
            await self._deletion(db, admin).delete_one(host_id)
        except HostMissing as exc:
            await self._report_host_selection_error(exc)
            raise
        except HostStillReferenced as exc:
            await self.raise_error(str(exc), 409, db=db)
            raise

    async def bulk_remove_hosts(
        self, db: AsyncSession, bulk_hosts: BulkHostSelection, admin: AdminDetails
    ) -> RemoveHostsResponse:
        try:
            removed = await self._deletion(db, admin).delete_selected(list(bulk_hosts.ids))
        except (EmptyHostSelection, HostMissing) as exc:
            await self._report_host_selection_error(exc)
            raise
        except HostStillReferenced as exc:
            await self.raise_error(str(exc), 409, db=db)
            raise
        return RemoveHostsResponse(hosts=[str(host.id) for host in removed], count=len(removed))

    async def bulk_set_hosts_disabled(
        self, db: AsyncSession, bulk_hosts: BulkHostSelection, admin: AdminDetails, *, is_disabled: bool
    ) -> BulkHostsActionResponse:
        store = SqlHostStatus(db)
        effects = RuntimeHostWrites(db, admin.username, lambda host_id: store.rows[host_id])
        try:
            changed = await HostStatusChanges(store, effects).set_disabled(list(bulk_hosts.ids), is_disabled=is_disabled)
        except (EmptyHostSelection, HostMissing) as exc:
            await self._report_host_selection_error(exc)
            raise
        return BulkHostsActionResponse(hosts=[str(host_id) for host_id in changed], count=len(changed))
