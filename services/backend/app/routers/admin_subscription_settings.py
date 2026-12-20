"""Session-only management of the current administrator's outbound webhooks."""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field, SecretStr, field_validator
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.db.base import begin_immediate_if_sqlite
from app.db.models import Admin
from app.models.admin import AdminDetails
from app.models.settings import AdminSubscriptionSettings
from app.subscription.adapters.owner_settings import (
    SettingsConflict,
    SigningKeyUnavailable,
    config_of,
    owner_settings,
    save_owner_settings,
    settings_version,
)

from .authentication import get_current_session

router = APIRouter(prefix="/api/admins/{admin_id}/subscription-settings", tags=["Admins"])


class VersionedSettings(AdminSubscriptionSettings):
    edit_version: str = Field(min_length=64, max_length=64)


class SettingsUpdate(VersionedSettings):
    signing_secret: SecretStr | None = Field(default=None, min_length=32, max_length=512)

    @field_validator("signing_secret")
    @classmethod
    def validate_secret(cls, value):
        if value is not None and len(value.get_secret_value().strip()) < 32:
            raise ValueError("Signing secret must contain at least 32 characters")
        return value


class SettingsView(VersionedSettings):
    signing_configured: bool


async def _operator(admin_id: int, admin: AdminDetails = Depends(get_current_session)):
    if admin.id != admin_id and not admin.is_owner:
        raise HTTPException(403, "Cannot manage another administrator's webhooks")
    return admin


@router.get("", response_model=SettingsView)
async def read_settings(admin_id: int, db: AsyncSession = Depends(get_db), _: AdminDetails = Depends(_operator)):
    if not await db.get(Admin, admin_id):
        raise HTTPException(404, "Administrator not found")
    row = await owner_settings(db, admin_id)
    return SettingsView(
        **config_of(row).model_dump(), signing_configured=bool(row and row.signing_key),
        edit_version=settings_version(admin_id, row),
    )


@router.put("", response_model=SettingsView)
async def update_settings(
    admin_id: int, body: SettingsUpdate, db: AsyncSession = Depends(get_db), admin: AdminDetails = Depends(_operator),
):
    config = AdminSubscriptionSettings.model_validate(body.model_dump(exclude={"signing_secret", "edit_version"}))
    try:
        await begin_immediate_if_sqlite(db)
        configured, version = await save_owner_settings(
            db, admin_id, config, body.signing_secret, private_allowed=admin.is_owner, expected_version=body.edit_version,
        )
    except SettingsConflict as error:
        raise HTTPException(409, "Subscription settings changed") from error
    except LookupError as error:
        raise HTTPException(404, "Administrator not found") from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    except SigningKeyUnavailable as error:
        raise HTTPException(503, "Signing key storage unavailable") from error
    return SettingsView(**config.model_dump(), signing_configured=configured, edit_version=version)
