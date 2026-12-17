from collections.abc import Awaitable

from app.client_template_management.adapters import (
    RenderedTemplateCodec,
    SqlClientTemplateStore,
    synchronize_client_templates,
)
from app.client_template_management.application import (
    create_template,
    delete_selected,
    delete_template,
    update_template,
    validate_content,
)
from app.client_template_management.domain import TemplateRejected
from app.db import AsyncSession
from app.db.crud.client_template import get_client_templates, get_client_templates_simple
from app.models.admin import AdminDetails
from app.models.client_template import (
    BulkClientTemplateSelection,
    ClientTemplateCreate,
    ClientTemplateListQuery,
    ClientTemplateModify,
    ClientTemplateResponse,
    ClientTemplateResponseList,
    ClientTemplateSimple,
    ClientTemplateSimpleListQuery,
    ClientTemplatesSimpleResponse,
    RemoveClientTemplatesResponse,
)

from . import BaseOperation


class ClientTemplateOperation(BaseOperation):
    @staticmethod
    async def _sync_client_template_cache() -> None:
        await synchronize_client_templates()

    async def _validate_template_content(self, template_type: str, content: str) -> None:
        try:
            validate_content(RenderedTemplateCodec(), template_type, content)
        except TemplateRejected as exc:
            await self.raise_error(message=exc.detail, code=exc.status)

    async def _handle_rejection[Result](self, work: Awaitable[Result]) -> Result:
        try:
            return await work
        except TemplateRejected as exc:
            await self.raise_error(message=exc.detail, code=exc.status)

    def _mutation_store(
        self, db: AsyncSession, admin: AdminDetails, *,
        draft: ClientTemplateCreate | None = None,
        patch: ClientTemplateModify | None = None,
    ) -> SqlClientTemplateStore:
        return SqlClientTemplateStore(
            db, admin, read=self.get_validated_client_template, validate=self._validate_template_content,
            missing_name=self.raise_error, synchronize=self._sync_client_template_cache, draft=draft, patch=patch,
        )

    async def create_client_template(
        self,
        db: AsyncSession,
        new_template: ClientTemplateCreate,
        admin: AdminDetails,
    ) -> ClientTemplateResponse:
        return await self._handle_rejection(create_template(
            self._mutation_store(db, admin, draft=new_template), new_template.template_type, new_template.content,
        ))

    async def get_client_templates(
        self,
        db: AsyncSession,
        query: ClientTemplateListQuery,
    ) -> ClientTemplateResponseList:
        templates, count = await get_client_templates(db, query=query)
        return ClientTemplateResponseList(templates=templates, count=count)

    async def get_client_templates_simple(
        self, db: AsyncSession, query: ClientTemplateSimpleListQuery
    ) -> ClientTemplatesSimpleResponse:
        rows, total = await get_client_templates_simple(db=db, query=query)

        templates = [
            ClientTemplateSimple(id=row[0], name=row[1], template_type=row[2], is_default=row[3]) for row in rows
        ]
        return ClientTemplatesSimpleResponse(templates=templates, total=total)

    async def modify_client_template(
        self,
        db: AsyncSession,
        template_id: int,
        modified_template: ClientTemplateModify,
        admin: AdminDetails,
    ) -> ClientTemplateResponse:
        return await self._handle_rejection(update_template(
            self._mutation_store(db, admin, patch=modified_template), template_id,
            modified_template.content, modified_template.is_default,
        ))

    async def remove_client_template(self, db: AsyncSession, template_id: int, admin: AdminDetails) -> None:
        await self._handle_rejection(delete_template(self._mutation_store(db, admin), template_id))

    async def bulk_remove_client_templates(
        self, db: AsyncSession, bulk_templates: BulkClientTemplateSelection, admin: AdminDetails
    ) -> RemoveClientTemplatesResponse:
        """Remove multiple client templates by ID - fast batch delete"""
        names = await self._handle_rejection(delete_selected(self._mutation_store(db, admin), list(bulk_templates.ids)))
        return RemoveClientTemplatesResponse(templates=names, count=len(names))
