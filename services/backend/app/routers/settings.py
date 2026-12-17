from fastapi import APIRouter, Depends, HTTPException

from app.db import AsyncSession, get_db
from app.db.crud.settings import (
    read_blazecore_traffic_accounting,
    read_traffic_accounting,
    write_blazecore_traffic_accounting,
    write_traffic_accounting,
)
from app.models.settings import General, SettingsSchema, TrafficAccountingSettings
from app.operation import OperatorType
from app.operation.settings import SettingsOperation
from app.settings_management.domain import SubscriptionSettingsOwnedElsewhere
from app.utils import responses

from .authentication import require_permission

settings_operator = SettingsOperation(operator_type=OperatorType.API)
router = APIRouter(tags=["Settings"], prefix="/api/settings", responses={401: responses._401, 403: responses._403})


@router.get("", response_model=SettingsSchema)
async def get_settings(db: AsyncSession = Depends(get_db), _=Depends(require_permission("settings", "read"))):
    return await settings_operator.get_settings(db)


@router.get("/general", response_model=General)
async def get_general_settings(
    db: AsyncSession = Depends(get_db), _=Depends(require_permission("settings", "read_general"))
):
    return await settings_operator.get_general_settings(db)


@router.put("", response_model=SettingsSchema)
async def modify_settings(
    modify: SettingsSchema, db: AsyncSession = Depends(get_db), _=Depends(require_permission("settings", "update"))
):
    try:
        return await settings_operator.modify_settings(db, modify)
    except SubscriptionSettingsOwnedElsewhere as exc:
        raise HTTPException(410, "Use PUT /api/subscription-access for subscription configuration") from exc


@router.get("/traffic-accounting", response_model=TrafficAccountingSettings)
async def get_traffic_accounting(
    db: AsyncSession = Depends(get_db), _=Depends(require_permission("settings", "read"))
):
    return await read_traffic_accounting(db)


@router.put("/traffic-accounting", response_model=TrafficAccountingSettings)
async def modify_traffic_accounting(
    settings: TrafficAccountingSettings,
    db: AsyncSession = Depends(get_db),
    _=Depends(require_permission("settings", "update")),
):
    updated = await write_traffic_accounting(db, settings)
    if updated is None:
        raise HTTPException(503, "Application settings are not initialized")
    return updated

@router.get("/blazecore-traffic-accounting", response_model=TrafficAccountingSettings)
async def get_blazecore_traffic_accounting(
    db: AsyncSession = Depends(get_db), _=Depends(require_permission("settings", "read")),
):
    return await read_blazecore_traffic_accounting(db)


@router.put("/blazecore-traffic-accounting", response_model=TrafficAccountingSettings)
async def modify_blazecore_traffic_accounting(
    settings: TrafficAccountingSettings, db: AsyncSession = Depends(get_db),
    _=Depends(require_permission("settings", "update")),
):
    updated = await write_blazecore_traffic_accounting(db, settings)
    if updated is None:
        raise HTTPException(503, "Application settings are not initialized")
    return updated
