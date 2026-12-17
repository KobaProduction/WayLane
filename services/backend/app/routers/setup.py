from contextlib import asynccontextmanager

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response

from app.admin_access.adapters.owner_setup import SQLOwnerSetup
from app.admin_access.application import owner_setup
from app.admin_access.domain.owner_setup import SetupFailure, SetupOutcome
from app.db import AsyncSession, get_db
from app.db.crud.temp_key import TempKeyConsumeError, consume_temp_key
from app.models.admin import AdminDetails
from app.models.setup import OwnerCreateRequest, OwnerResetRequest, OwnerUpgradeRequest
from app.routers.dependencies.request_context import get_client_ip
from app.utils import responses

router = APIRouter(tags=["Setup"], prefix="/api/setup")


async def _consume_key_or_raise(db: AsyncSession, key_str: str, action: str, request: Request) -> None:
    try:
        await consume_temp_key(db, key_str, action=action, ip=get_client_ip(request))
    except TempKeyConsumeError as exc:
        status_code = status.HTTP_400_BAD_REQUEST if exc.detail == "invalid key" else status.HTTP_410_GONE
        raise HTTPException(status_code=status_code, detail=exc.detail) from exc


@asynccontextmanager
async def _setup_http():
    try:
        yield
    except SetupFailure as exc:
        statuses = {
            SetupOutcome.CONFLICT: status.HTTP_409_CONFLICT,
            SetupOutcome.NOT_FOUND: status.HTTP_404_NOT_FOUND,
            SetupOutcome.INVALID: status.HTTP_400_BAD_REQUEST,
        }
        raise HTTPException(status_code=statuses[exc.outcome], detail=str(exc)) from exc


@router.post(
    "/owner",
    response_model=AdminDetails,
    status_code=status.HTTP_201_CREATED,
    responses={
        400: responses._400,
        409: responses._409,
        410: {"description": "Key already used or expired"},
    },
)
async def create_owner(
    body: OwnerCreateRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Create the owner admin using a one-time temp key."""
    port = SQLOwnerSetup(
        db, lambda action: _consume_key_or_raise(db, body.key, action, request),
        username=body.username, password=body.password,
    )
    async with _setup_http():
        return await owner_setup.create_owner(port)


@router.patch(
    "/owner",
    response_model=AdminDetails,
    responses={
        400: responses._400,
        404: responses._404,
        410: {"description": "Key already used or expired"},
    },
)
async def reset_owner_password(
    body: OwnerResetRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Reset the owner admin's password using a one-time temp key."""
    port = SQLOwnerSetup(db, lambda action: _consume_key_or_raise(db, body.key, action, request), password=body.password)
    async with _setup_http():
        return await owner_setup.reset_owner(port)


@router.delete(
    "/owner",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        400: responses._400,
        404: responses._404,
        410: {"description": "Key already used or expired"},
    },
)
async def delete_owner(
    request: Request,
    db: AsyncSession = Depends(get_db),
    key: str = Query(..., description="One-time temp key for deleting the owner admin"),
):
    """Delete the owner admin using a one-time temp key."""
    port = SQLOwnerSetup(db, lambda action: _consume_key_or_raise(db, key, action, request))
    async with _setup_http():
        await owner_setup.delete_owner(port)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/owner/upgrade",
    response_model=AdminDetails,
    responses={
        400: responses._400,
        404: responses._404,
        409: responses._409,
        410: {"description": "Key already used or expired"},
    },
)
async def upgrade_owner(
    body: OwnerUpgradeRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Upgrade an existing admin to owner using a one-time temp key."""
    port = SQLOwnerSetup(db, lambda action: _consume_key_or_raise(db, body.key, action, request), username=body.username)
    async with _setup_http():
        return await owner_setup.upgrade_owner(port)
