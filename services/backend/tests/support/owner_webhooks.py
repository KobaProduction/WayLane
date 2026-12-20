"""Disposable admin with an isolated, encrypted signing key for device tests."""

from uuid import uuid4

from cryptography.fernet import Fernet
from pydantic import SecretStr

from app.db.models import Admin, AdminRole
from app.models.settings import AdminSubscriptionSettings, DeviceEventSettings
from app.subscription.adapters.owner_settings import save_owner_settings, settings_version


async def webhook_owner(db, monkeypatch, url="https://fixture.invalid", key="test-only-device-signing-secret-for-mocks"):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    role = AdminRole(name=uuid4().hex)
    db.add(role)
    await db.flush()
    owner = Admin(username=uuid4().hex, hashed_password="fixture", role_id=role.id)
    db.add(owner)
    await db.flush()
    config = AdminSubscriptionSettings(device_events=DeviceEventSettings(webhook_enabled=True, webhook_url=url))
    await save_owner_settings(
        db, owner.id, config, SecretStr(key), private_allowed=False, expected_version=settings_version(owner.id, None),
    )
    return owner.id
