"""The password token endpoint owns HTTP translation, not admission policy."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient

from app.admin_access.application.sessions import issue_password_token
from app.admin_access.domain.sessions import DisabledAccount, PasswordRejected
from app.models.admin import AdminStatus, AdminValidationResult
from app.routers import admin, authentication


class _TokenPort:
    def __init__(self, account, fail=False):
        self.account = account
        self.fail = fail
        self.stages = []

    async def verify_credentials(self):
        self.stages.append("verify")
        return self.account

    def disabled(self, account):
        self.stages.append("status")
        return account == "disabled"

    def audit_failure(self):
        self.stages.append("audit-fail")

    def audit_success(self, account):
        self.stages.append("audit-success")

    async def issue(self, account):
        self.stages.append("issue")
        if self.fail:
            raise RuntimeError("issuer unavailable")
        return "signed"


@pytest.mark.parametrize(
    ("account", "error", "expected"),
    [
        (None, PasswordRejected, ["verify", "audit-fail"]),
        ("disabled", DisabledAccount, ["verify", "status", "audit-fail"]),
    ],
)
@pytest.mark.asyncio
async def test_rejected_login_audits_without_signing(account, error, expected):
    port = _TokenPort(account)
    with pytest.raises(error):
        await issue_password_token(port)
    assert port.stages == expected


@pytest.mark.asyncio
async def test_admitted_login_schedules_success_before_signing_even_when_issuer_fails():
    for fail in (False, True):
        port = _TokenPort("active", fail)
        if fail:
            with pytest.raises(RuntimeError, match="issuer unavailable"):
                await issue_password_token(port)
        else:
            assert await issue_password_token(port) == "signed"
        assert port.stages == ["verify", "status", "audit-success", "issue"]


@pytest.mark.parametrize(
    ("status", "http_status", "detail"),
    [
        (None, 401, "Incorrect username or password"),
        (AdminStatus.disabled, 403, "your account has been disabled"),
        (AdminStatus.active, 200, None),
        ("environment-disallowed", 400, "env admin not allowed in production"),
    ],
)
@pytest.mark.asyncio
async def test_password_route_keeps_exact_status_audit_and_credential_binding(monkeypatch, status, http_status, detail):
    app = FastAPI()
    app.include_router(admin.router)
    db = SimpleNamespace()
    app.dependency_overrides[admin.get_db] = lambda: db

    async def verify(*_args):
        if status == "environment-disallowed":
            raise HTTPException(400, detail)
        if status is None:
            return None
        return AdminValidationResult(id=9, username="canonical", status=status, hashed_password="synthetic-binding")

    validate = AsyncMock(side_effect=verify)
    audit = AsyncMock()
    signer = AsyncMock(return_value="signed")
    monkeypatch.setattr(admin, "validate_admin", validate)
    monkeypatch.setattr(admin.notification, "admin_login", audit)
    monkeypatch.setattr(admin, "create_admin_token", signer)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/admin/token", data={"username": "submitted", "password": "test-proof"})
    assert response.status_code == http_status
    validate.assert_awaited_once_with(db, "submitted", "test-proof")
    if http_status == 200:
        assert response.json()["access_token"] == "signed"
        signer.assert_awaited_once_with(9, "canonical", "synthetic-binding")
        audit.assert_called_once_with("canonical")
    elif http_status in (401, 403):
        assert response.json() == {"detail": detail}
        assert response.headers["WWW-Authenticate"] == "Bearer"
        audit.assert_called_once_with("submitted")
        signer.assert_not_called()
    else:
        assert response.json() == {"detail": detail}
        audit.assert_not_called()
        signer.assert_not_called()


@pytest.mark.parametrize("debug", [False, True])
def test_environment_admin_resolution_uses_same_debug_policy(monkeypatch, debug):
    settings = SimpleNamespace(sudoers={"fixture-admin": "fixture-value"})
    monkeypatch.setattr(authentication, "auth_settings", settings)
    monkeypatch.setattr(authentication, "runtime_settings", SimpleNamespace(debug=debug))
    identity = authentication._environment_identity("fixture-admin")
    assert (identity is not None) == authentication._environment_admin_enabled() == debug
    assert authentication._environment_identity("unconfigured") is None
