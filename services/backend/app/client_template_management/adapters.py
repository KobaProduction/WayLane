"""Bind the use cases to Jinja/YAML/JSON, existing SQL and cache invalidation."""

import json
from typing import Literal

import yaml
from sqlalchemy.exc import IntegrityError

from app.db import AsyncSession
from app.db.crud.client_template import (
    clear_host_subscription_template_overrides,
    count_client_templates_by_type,
    create_client_template,
    get_client_template_by_id,
    get_client_templates,
    get_client_templates_simple,
    get_first_template_by_type,
    modify_client_template,
    remove_client_template,
    remove_client_templates,
    set_default_template,
)
from app.db.models import ClientTemplate
from app.models.admin import AdminDetails
from app.models.client_template import (
    ClientTemplateCreate,
    ClientTemplateListQuery,
    ClientTemplateModify,
    ClientTemplateResponse,
    ClientTemplateResponseList,
    ClientTemplateSimple,
    ClientTemplateSimpleListQuery,
    ClientTemplatesSimpleResponse,
    ClientTemplateType,
)
from app.nats.message import MessageTopic
from app.nats.router import router
from app.observability.adapters.logging import get_logger
from app.subscription.adapters.client_templates import refresh_client_templates_cache
from app.templates import render_template_string

from .application import validate_content
from .domain import TemplateRef, TemplateRejected

logger = get_logger("client-template-operation")


class RenderedTemplateCodec:
    def decode(self, kind: str, content: str) -> object:
        if kind == ClientTemplateType.clash_subscription:
            return yaml.safe_load(render_template_string(
                content, {"conf": {"proxies": [], "proxy-groups": [], "rules": []}, "proxy_remarks": []},
            ))
        return json.loads(render_template_string(content))


async def synchronize_client_templates() -> None:
    await refresh_client_templates_cache()
    await router.publish(MessageTopic.CLIENT_TEMPLATE, {"action": "refresh"})


async def read_client_template(db: AsyncSession, template_id: int) -> ClientTemplate:
    row = await get_client_template_by_id(db, template_id)
    if row is None:
        raise TemplateRejected(404, "Client template not found")
    return row


async def list_client_templates(db: AsyncSession, query: ClientTemplateListQuery) -> ClientTemplateResponseList:
    templates, count = await get_client_templates(db, query=query)
    return ClientTemplateResponseList(templates=templates, count=count)


async def list_simple_client_templates(
    db: AsyncSession, query: ClientTemplateSimpleListQuery
) -> ClientTemplatesSimpleResponse:
    rows, total = await get_client_templates_simple(db=db, query=query)
    templates = [
        ClientTemplateSimple(id=row[0], name=row[1], template_type=row[2], is_default=row[3]) for row in rows
    ]
    return ClientTemplatesSimpleResponse(templates=templates, total=total)


class SqlClientTemplateStore:
    def __init__(
        self, db: AsyncSession, admin: AdminDetails, *,
        draft: ClientTemplateCreate | None = None, patch: ClientTemplateModify | None = None,
    ):
        self.db = db
        self.admin = admin
        self.draft = draft
        self.patch = patch
        self.rows: dict[int, ClientTemplate] = {}

    async def validate(self, kind: str, content: str) -> None:
        validate_content(RenderedTemplateCodec(), kind, content)

    async def synchronize(self) -> None:
        await synchronize_client_templates()

    def _remember(self, row: ClientTemplate) -> TemplateRef:
        self.rows[row.id] = row
        return TemplateRef(row.id, row.name, str(row.template_type), row.is_default, row.is_system)

    async def find(self, template_id: int) -> TemplateRef:
        return self._remember(await read_client_template(self.db, template_id))

    async def find_selected(self, ids: list[int]) -> list[TemplateRef]:
        rows, _ = await get_client_templates(self.db, ClientTemplateListQuery(ids=ids, limit=len(ids)))
        return [self._remember(row) for row in rows]

    async def create(self) -> TemplateRef:
        assert self.draft is not None
        try:
            return self._remember(await create_client_template(self.db, self.draft))
        except IntegrityError as exc:
            await self.db.rollback()
            raise TemplateRejected(409, "Template with this name already exists for this type") from exc

    async def edit(self, template: TemplateRef) -> TemplateRef:
        assert self.patch is not None
        try:
            return self._remember(await modify_client_template(self.db, self.rows[template.id], self.patch))
        except IntegrityError as exc:
            await self.db.rollback()
            raise TemplateRejected(409, "Template with this name already exists for this type") from exc

    async def count_kind(self, kind: str) -> int:
        return await count_client_templates_by_type(self.db, ClientTemplateType(kind))

    async def replacement(self, kind: str, excludes: set[int], *, single: bool) -> TemplateRef | None:
        args = {"exclude_id": next(iter(excludes))} if single else {"exclude_ids": excludes}
        row = await get_first_template_by_type(self.db, ClientTemplateType(kind), **args)
        return self._remember(row) if row is not None else None

    async def make_default(self, template: TemplateRef) -> None:
        await set_default_template(self.db, self.rows[template.id])

    async def clear_host_refs(self, ids: list[int] | set[int]) -> int:
        return await clear_host_subscription_template_overrides(self.db, ids)

    async def remove(self, template: TemplateRef) -> None:
        await remove_client_template(self.db, self.rows[template.id])

    async def remove_many(self, ids: list[int]) -> None:
        await remove_client_templates(self.db, ids)

    def project(self, template: TemplateRef) -> ClientTemplateResponse:
        return ClientTemplateResponse.model_validate(self.rows[template.id])

    def log(
        self, template: TemplateRef, action: Literal["created", "modified", "deleted"], cleared: int | None = None,
    ) -> None:
        log_line = f'Client template "{template.name}" ({template.kind}) {action} by admin "{self.admin.username}"'
        if cleared is not None:
            log_line += f" and cleared from {cleared} host(s)"
        logger.info(log_line)

    def log_cleared(self, count: int) -> None:
        logger.info(f"Cleared deleted client template overrides from {count} host(s)")
