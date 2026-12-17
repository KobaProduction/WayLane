from contextlib import contextmanager

from fastapi import APIRouter, Depends, HTTPException, status

from app.client_template_management.adapters import (
    SqlClientTemplateStore,
    list_client_templates,
    list_simple_client_templates,
    read_client_template,
)
from app.client_template_management.application import (
    create_template,
    delete_selected,
    delete_template,
    update_template,
)
from app.client_template_management.domain import TemplateRejected
from app.db import AsyncSession, get_db
from app.models.admin import AdminDetails
from app.models.client_template import (
    BulkClientTemplateSelection,
    ClientTemplateCreate,
    ClientTemplateModify,
    ClientTemplateResponse,
    ClientTemplateResponseList,
    ClientTemplatesSimpleResponse,
    RemoveClientTemplatesResponse,
)
from app.utils import responses

from .authentication import require_permission
from .dependencies import get_client_template_list_query, get_client_template_simple_list_query

router = APIRouter(
    tags=["Client Template"],
    prefix="/api/client_template",
    responses={401: responses._401, 403: responses._403},
)

@contextmanager
def _template_request():
    try:
        yield
    except TemplateRejected as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc


@router.post("", response_model=ClientTemplateResponse, status_code=status.HTTP_201_CREATED)
async def create_client_template(
    new_template: ClientTemplateCreate,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("client_templates", "create")),
):
    with _template_request():
        store = SqlClientTemplateStore(db, admin, draft=new_template)
        return await create_template(store, new_template.template_type, new_template.content)


@router.get("/{template_id}", response_model=ClientTemplateResponse)
async def get_client_template(
    template_id: int,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("client_templates", "read")),
):
    with _template_request():
        return await read_client_template(db, template_id)


@router.put("/{template_id}", response_model=ClientTemplateResponse)
async def modify_client_template(
    template_id: int,
    modified_template: ClientTemplateModify,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("client_templates", "update")),
):
    with _template_request():
        store = SqlClientTemplateStore(db, admin, patch=modified_template)
        return await update_template(store, template_id, modified_template.content, modified_template.is_default)


@router.delete("/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_client_template(
    template_id: int,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("client_templates", "delete")),
):
    with _template_request():
        await delete_template(SqlClientTemplateStore(db, admin), template_id)
    return {}


@router.get("s", response_model=ClientTemplateResponseList)
async def get_client_templates(
    query=Depends(get_client_template_list_query),
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("client_templates", "read")),
):
    return await list_client_templates(db, query=query)


@router.get("s/simple", response_model=ClientTemplatesSimpleResponse)
async def get_client_templates_simple(
    query=Depends(get_client_template_simple_list_query),
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("client_templates", "read_simple")),
):
    return await list_simple_client_templates(db=db, query=query)


@router.post(
    "s/bulk/delete",
    response_model=RemoveClientTemplatesResponse,
    responses={400: responses._400, 403: responses._403, 404: responses._404},
)
async def bulk_delete_client_templates(
    bulk_templates: BulkClientTemplateSelection,
    db: AsyncSession = Depends(get_db),
    admin: AdminDetails = Depends(require_permission("client_templates", "delete")),
):
    """Delete selected client templates by ID."""
    with _template_request():
        names = await delete_selected(SqlClientTemplateStore(db, admin), list(bulk_templates.ids))
        return RemoveClientTemplatesResponse(templates=names, count=len(names))
