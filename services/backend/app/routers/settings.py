from fastapi import APIRouter, Depends, HTTPException, Response

from app.db import AsyncSession, get_db
from app.db.crud.settings import (
    read_blazecore_traffic_accounting,
    read_traffic_accounting,
    write_blazecore_traffic_accounting,
    write_traffic_accounting,
)
from app.models.settings import General, SettingsSchema, SettingsUpdate, TrafficAccountingSettings
from app.settings_management.adapters import load_general_settings_view, load_settings_view, write_settings_view
from app.settings_management.domain import (
    WEBHOOK_SECRET_UNCHANGED,
    SubscriptionSettingsOwnedElsewhere,
    WebhookSecretUnavailable,
)
from app.utils import responses

from .authentication import require_permission

router = APIRouter(tags=["Settings"], prefix="/api/settings", responses={401: responses._401, 403: responses._403})


def _public_settings(view: SettingsSchema) -> SettingsSchema:
    webhook = view.webhook
    if webhook is None:
        return view
    masked = [
        item.model_copy(update={"secret": WEBHOOK_SECRET_UNCHANGED if item.secret else ""})
        for item in webhook.webhooks
    ]
    return view.model_copy(update={"webhook": webhook.model_copy(update={"webhooks": masked})})


@router.get("", response_model=SettingsSchema, dependencies=[Depends(responses.prevent_credential_caching)])
async def get_settings(db: AsyncSession = Depends(get_db), _=Depends(require_permission("settings", "read"))):
    return _public_settings(await load_settings_view(db))


@router.get("/general", response_model=General)
async def get_general_settings(
    db: AsyncSession = Depends(get_db), _=Depends(require_permission("settings", "read_general"))
):
    return await load_general_settings_view(db)


@router.put(
    "", response_model=SettingsSchema, dependencies=[Depends(responses.prevent_credential_caching)],
    responses={
        410: {"model": responses.HTTPException, "description": "Use the subscription access write API"},
        422: {"model": responses.FieldOrMessageValidationError, "description": "Invalid settings or webhook credentials"},
    },
)
async def modify_settings(
    modify: SettingsUpdate, response: Response,
    db: AsyncSession = Depends(get_db), _=Depends(require_permission("settings", "update")),
):
    try:
        saved, refreshed = await write_settings_view(db, modify)
        response.headers["X-WayLane-Settings-Refresh"] = "confirmed" if refreshed else "unconfirmed"
        return _public_settings(saved)
    except SubscriptionSettingsOwnedElsewhere as exc:
        raise HTTPException(410, "Use PUT /api/subscription-access for subscription configuration") from exc
    except WebhookSecretUnavailable as exc:
        raise HTTPException(422, "Enter a webhook secret for destinations without an unambiguous saved secret") from exc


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
