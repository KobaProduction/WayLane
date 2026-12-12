"""One operator API for the existing subscription delivery and admission owners."""

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models.admin import AdminDetails
from app.models.subscription_access import SubscriptionAccessSnapshot
from app.operation.subscription_access import read_subscription_access, update_subscription_access

from .authentication import require_permission

router = APIRouter(prefix="/api/subscription-access", tags=["Subscription Access"])


@router.get("", response_model=SubscriptionAccessSnapshot)
async def get_subscription_access(
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "read")),
):
    response.headers["Cache-Control"] = "no-store"
    return await read_subscription_access(db)


@router.put("", response_model=SubscriptionAccessSnapshot)
async def save_subscription_access(
    body: SubscriptionAccessSnapshot,
    response: Response,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_permission("settings", "update")),
):
    response.headers["Cache-Control"] = "no-store"
    return await update_subscription_access(db, body)
