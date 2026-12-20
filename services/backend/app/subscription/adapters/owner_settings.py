"""Subscription integrations owned by a single administrator."""

import hashlib
import json
import os
from uuid import uuid4

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.credential_material.adapters.deployment_key import deployment_vault
from app.db.models import Admin, Subscription, admin_subscription_settings as settings
from app.db.subscription_events import subscription_device_events as events
from app.db.subscription_reconcile import commit_with_reconcile_intent
from app.models.settings import AdminSubscriptionSettings
from app.subscription.domain.access import validate_owner_change
from app.subscription.domain.webhook_policy import validate_destination


class SettingsConflict(Exception):
    pass


class SigningKeyUnavailable(Exception):
    pass


def _vault(admin_id: int) -> Fernet:
    try:
        return deployment_vault(context=f"waylane:admin-webhooks:{admin_id}:v1".encode())
    except ValueError as error:
        raise SigningKeyUnavailable from error


def signing_secret(row) -> str:
    if not row.signing_key:
        raise SigningKeyUnavailable
    try:
        return _vault(row.admin_id).decrypt(row.signing_key.encode()).decode()
    except InvalidToken as error:
        raise SigningKeyUnavailable from error


def validate_webhook_url(url: str, *, allow_private_network: bool = False) -> str:
    return validate_destination(
        url, private_approved=allow_private_network, local_test=os.getenv("WAYLANE_WEBHOOK_ALLOW_LOCAL_TEST") == "1",
    )


async def owner_settings(db: AsyncSession, admin_id: int, *, lock: bool = False):
    query = select(settings).where(settings.c.admin_id == admin_id)
    result = await db.execute(query.with_for_update() if lock else query)
    return result.first()


def config_of(row) -> AdminSubscriptionSettings:
    return AdminSubscriptionSettings.model_validate(row.config) if row else AdminSubscriptionSettings()


def _validated_values(admin_id, config, key, private_allowed, current):
    document = config.model_dump(mode="json")
    changed = validate_owner_change(
        document, config_of(current).model_dump(mode="json"), signing_ready=bool(key),
        private_allowed=private_allowed, local_test=os.getenv("WAYLANE_WEBHOOK_ALLOW_LOCAL_TEST") == "1",
    )
    return {
        **({"device_route": uuid4().hex} if changed or not current else {}),
        "admin_id": admin_id,
        "payment_required": config.commercial_access_webhook.enabled,
        "device_enabled": config.device_events.webhook_enabled,
        "config": document,
        "signing_key": key,
    }


def settings_version(admin_id, row):
    return _version(admin_id, config_of(row), row.signing_key if row else None)


def _version(admin_id, config, encrypted_key):
    state = [admin_id, config.model_dump(mode="json"), encrypted_key]
    return hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest()


async def save_owner_settings(db, admin_id, config, secret, *, private_allowed, expected_version):
    if not await db.scalar(select(Admin.id).where(Admin.id == admin_id).with_for_update()):
        raise LookupError
    current = await owner_settings(db, admin_id, lock=True)
    if expected_version != settings_version(admin_id, current):
        raise SettingsConflict
    key = current.signing_key if current else None
    if secret:
        key = _vault(admin_id).encrypt(secret.get_secret_value().encode()).decode()
    values = _validated_values(admin_id, config, key, private_allowed, current)
    await _persist_settings(db, admin_id, current, values)
    return bool(key), _version(admin_id, config, key)


async def _persist_settings(db, admin_id, current, values):
    statement = update(settings).where(settings.c.admin_id == admin_id) if current else insert(settings)
    await db.execute(statement.values(**values))
    if current and "device_route" in values:
        await cancel_unroutable(db, admin_id)
    if bool(current and current.payment_required) != values["payment_required"]:
        await commit_with_reconcile_intent(db)
    else:
        await db.commit()


async def cancel_unroutable(db, admin_id=None):
    query = update(events).where(
        events.c.status.in_(("pending", "sending", "failed", "exhausted")), ~routable_events().exists(),
    )
    if admin_id is not None:
        query = query.where(events.c.admin_id == admin_id)
    return await db.execute(query.values(
        status="cancelled", delivery_token=None, lease_until=None, next_attempt_at=None,
    ))


async def device_route(db: AsyncSession, uuid):
    query = select(settings.c.admin_id, settings.c.device_route).join(
        Subscription, Subscription.admin_id == settings.c.admin_id,
    ).where(Subscription.uuid == uuid, settings.c.device_enabled.is_(True), settings.c.device_route.is_not(None))
    return (await db.execute(query)).one_or_none()


def routable_events():
    return select(settings).join(Subscription, Subscription.admin_id == settings.c.admin_id).where(
        settings.c.device_enabled.is_(True), events.c.admin_id == settings.c.admin_id,
        events.c.subscription_uuid == Subscription.uuid, events.c.device_route == settings.c.device_route,
    ).correlate(events)
