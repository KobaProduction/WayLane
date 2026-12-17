"""Exercise passkey orchestration against first-party local HTTP and a proof stub."""
import asyncio
import json
from base64 import urlsafe_b64encode
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

from sqlalchemy import select

from app.db.models import AdminPasskey, PasskeyChallenge
from app.routers import passkey
from tests.api import TestSession, client
from tests.api.helpers import auth_headers, create_admin, delete_admin


def _b64(value: bytes) -> str:
    return urlsafe_b64encode(value).decode().rstrip("=")


def test_authenticated_passkey_consumes_once_then_persists_counter(access_token, monkeypatch):
    account = create_admin(access_token)
    account_id = account["id"]
    credential_id, challenge = uuid4().bytes, uuid4().bytes

    async def seed():
        async with TestSession() as db:
            db.add(AdminPasskey(
                admin_id=account_id, name="Local fixture", credential_id=credential_id,
                public_key=b"synthetic fixture only", sign_count=4,
            ))
            db.add(PasskeyChallenge(
                challenge=challenge, admin_id=account_id, kind="login", expires_at=datetime.now(UTC) + timedelta(minutes=2),
            ))
            await db.commit()

    async def counter():
        async with TestSession() as db:
            return await db.scalar(select(AdminPasskey.sign_count).where(AdminPasskey.admin_id == account_id))

    proof_calls = []

    def verify(**arguments):
        assert arguments["expected_challenge"] == challenge
        assert arguments["credential_current_sign_count"] == 4
        proof_calls.append(1)
        return SimpleNamespace(new_sign_count=5)

    monkeypatch.setattr(passkey, "verify_authentication_response", verify)
    body = {"username": account["username"], "credential": {
        "rawId": _b64(credential_id),
        "response": {"clientDataJSON": _b64(json.dumps({"challenge": _b64(challenge)}).encode())},
    }}
    endpoint = "/api/admin/passkey/login/verify"
    try:
        asyncio.run(seed())
        response = client.post(endpoint, json=body)
        assert response.status_code == 200
        assert asyncio.run(counter()) == 5
        assert proof_calls == [1]

        replay = client.post(endpoint, json=body)
        assert replay.status_code == 400
        assert replay.json()["detail"] == "Passkey challenge is invalid or expired"
        assert proof_calls == [1]
        assert asyncio.run(counter()) == 5
    finally:
        delete_admin(access_token, account["username"])


def test_existing_admin_permission_cannot_register_for_another_account(access_token):
    account = create_admin(access_token)
    try:
        response = client.post(
            f"/api/admin/passkey/admins/{account['id']}/register/options", headers=auth_headers(access_token)
        )
        assert response.status_code == 403
        assert response.json()["detail"] == "You can only register passkeys for your own account"
    finally:
        delete_admin(access_token, account["username"])
