import base64
import json
import secrets
from binascii import Error as BinaryEncodingError
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import options_to_json
from webauthn.helpers.exceptions import (
    InvalidAuthenticationResponse,
    InvalidBackupFlags,
    InvalidCBORData,
    InvalidCertificateChain,
    InvalidJSONStructure,
    InvalidPublicKeyStructure,
    InvalidRegistrationResponse,
    InvalidTPMCertInfoStructure,
    InvalidTPMPubAreaStructure,
    SignatureVerificationException,
    UnsupportedAlgorithm,
    UnsupportedEC2Curve,
    UnsupportedPublicKey,
    UnsupportedPublicKeyType,
)
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.admin_access.adapters.passkeys import SQLPasskeyRemoval
from app.admin_access.application.passkeys import authenticate_passkey, register_passkey, remove_passkey
from app.admin_access.domain.passkeys import (
    PasskeyAccessDenied,
    PasskeyAccount,
    PasskeyLoginDenied,
    PasskeyNotFound,
    PasskeyOwnerNotFound,
    authorize_target,
    require_passkey_account,
)
from app.db import AsyncSession, get_db
from app.db.models import Admin, AdminPasskey, AdminStatus, PasskeyChallenge
from app.models.admin import AdminDetails, Token
from app.operation.permissions import PermissionDenied, enforce_permission, enforce_scope
from app.utils.jwt import create_admin_token
from app.utils.responses import prevent_credential_caching

from .authentication import get_current, get_current_session

router = APIRouter(tags=["Passkeys"], prefix="/api/admin/passkey")

# Only failures attributable to a submitted credential belong in the 4xx mapping.
# Authentication uses a server-stored public key; key decoding faults there are not bad proofs.
INVALID_AUTHENTICATION_PROOF = (
    InvalidAuthenticationResponse, InvalidJSONStructure, InvalidBackupFlags, BinaryEncodingError,
)
INVALID_REGISTRATION_PROOF = (
    InvalidRegistrationResponse, InvalidJSONStructure, InvalidBackupFlags, InvalidCBORData,
    InvalidCertificateChain, InvalidPublicKeyStructure, InvalidTPMCertInfoStructure, InvalidTPMPubAreaStructure,
    SignatureVerificationException, UnsupportedAlgorithm, UnsupportedEC2Curve, UnsupportedPublicKey,
    UnsupportedPublicKeyType,
)


class PasskeyOptionsRequest(BaseModel):
    username: str | None = Field(default=None, max_length=128)


class PasskeyRegistrationRequest(BaseModel):
    credential: dict
    name: str = Field(default="This device", max_length=128)


class PasskeyInfo(BaseModel):
    id: int
    name: str


class PasskeyAuthenticationRequest(BaseModel):
    username: str | None = Field(default=None, max_length=128)
    credential: dict


@router.get("", response_model=list[PasskeyInfo])
async def list_passkeys(admin: AdminDetails = Depends(get_current), db: AsyncSession = Depends(get_db)):
    rows = (
        await db.execute(select(AdminPasskey).where(AdminPasskey.admin_id == admin.id).order_by(AdminPasskey.id))
    ).scalars().all()
    return [{"id": row.id, "name": row.name} for row in rows]


async def _authorize_target_admin(
    target_id: int, current_admin: AdminDetails, db: AsyncSession, *, self_only: bool = False
) -> Admin:
    target = (await db.execute(select(Admin).where(Admin.id == target_id))).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=404, detail="Admin not found")

    try:
        authorize_target(
            current_admin.id, target.id,
            enforce_other=lambda: enforce_permission(current_admin, "admins", "passkeys"),
            self_only=self_only,
        )
    except (PermissionDenied, PasskeyAccessDenied) as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return target


def _enforce_passkey_delegation(admin: AdminDetails, target_id: int | None) -> None:
    enforce_permission(admin, "admins", "passkeys")
    enforce_scope(admin, "admins", "passkeys", target_id)


@router.get("/admins/{admin_id}", response_model=list[PasskeyInfo])
async def list_admin_passkeys(
    admin_id: int,
    current_admin: AdminDetails = Depends(get_current),
    db: AsyncSession = Depends(get_db),
):
    try:
        authorize_target(
            current_admin.id, admin_id,
            enforce_other=lambda: _enforce_passkey_delegation(current_admin, admin_id),
        )
    except PermissionDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc

    if await db.scalar(select(Admin.id).where(Admin.id == admin_id)) is None:
        raise HTTPException(status_code=404, detail="Admin not found")
    rows = (
        await db.execute(select(AdminPasskey).where(AdminPasskey.admin_id == admin_id).order_by(AdminPasskey.id))
    ).scalars().all()
    return [{"id": row.id, "name": row.name} for row in rows]


async def _remove_passkey_http(
    db: AsyncSession, admin: AdminDetails, passkey_id: int, *, target_id: int | None = None,
) -> dict[str, bool]:
    try:
        await remove_passkey(
            SQLPasskeyRemoval(db), actor_id=admin.id, passkey_id=passkey_id, target_id=target_id,
            enforce_other=lambda: _enforce_passkey_delegation(admin, target_id),
        )
    except PasskeyOwnerNotFound as exc:
        raise HTTPException(status_code=404, detail="Admin not found") from exc
    except PasskeyNotFound as exc:
        raise HTTPException(status_code=404, detail="Passkey not found") from exc
    except PermissionDenied as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return {"ok": True}


@router.delete("/admins/{admin_id}/{passkey_id}")
async def delete_admin_passkey(
    admin_id: int,
    passkey_id: int,
    current_admin: AdminDetails = Depends(get_current),
    db: AsyncSession = Depends(get_db),
):
    return await _remove_passkey_http(db, current_admin, passkey_id, target_id=admin_id)


@router.delete("/{passkey_id}")
async def delete_passkey(passkey_id: int, admin: AdminDetails = Depends(get_current), db: AsyncSession = Depends(get_db)):
    return await _remove_passkey_http(db, admin, passkey_id)


def _rp_config(request: Request) -> tuple[str, str]:
    from config import auth_settings

    # The browser's Origin header is the most reliable source when the API is
    # behind a proxy or the dashboard is opened through a different hostname.
    # WebAuthn requires the RP ID to be the current host or one of its suffixes.
    browser_origin = request.headers.get("origin", "").strip().rstrip("/")
    if browser_origin:
        browser_parsed = urlsplit(browser_origin)
        browser_host = browser_parsed.hostname
        if not browser_host:
            raise HTTPException(status_code=500, detail="Origin must be a valid browser origin")
        current_origin = browser_origin
    else:
        scheme = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
        host = request.headers.get("x-forwarded-host", request.url.netloc).split(",")[0].strip()
        current_origin = f"{scheme}://{host}".rstrip("/")
        browser_parsed = urlsplit(current_origin)
        browser_host = browser_parsed.hostname

    if not browser_host:
        raise HTTPException(status_code=500, detail="Could not determine passkey relying-party host")

    configured_origin = auth_settings.passkey_origin.strip().rstrip("/")
    configured_rp_id = auth_settings.passkey_rp_id.strip()
    if configured_origin:
        configured_parsed = urlsplit(configured_origin)
        configured_host = configured_parsed.hostname
        if not configured_host:
            raise HTTPException(status_code=500, detail="PASSKEY_ORIGIN must be a valid origin")

        configured_rp_id = configured_rp_id or configured_host

    if configured_rp_id:
        matches_current_host = browser_host == configured_rp_id or browser_host.endswith(f".{configured_rp_id}")
        if matches_current_host:
            # The RP ID may be shared by subdomains, but verification must use
            # the exact origin from which the dashboard was opened.
            return configured_rp_id, current_origin

    # A configured origin for another deployment must not be sent to the
    # browser. Fall back to the actual dashboard host so local/IP deployments
    # and alternate reverse-proxy domains can register passkeys correctly.
    return browser_host, current_origin


async def _save_challenge(db: AsyncSession, challenge: bytes, kind: str, admin_id: int | None) -> None:
    await db.execute(delete(PasskeyChallenge).where(PasskeyChallenge.expires_at < datetime.now(UTC)))
    db.add(
        PasskeyChallenge(
            challenge=challenge,
            admin_id=admin_id,
            kind=kind,
            expires_at=datetime.now(UTC) + timedelta(minutes=2),
        )
    )
    await db.commit()


async def _consume_challenge(db: AsyncSession, challenge: bytes, kind: str, admin_id: int | None) -> None:
    # A conditional delete lets only one concurrent request consume the challenge.
    result = await db.execute(
        delete(PasskeyChallenge).where(
            PasskeyChallenge.challenge == challenge,
            PasskeyChallenge.kind == kind,
            PasskeyChallenge.admin_id == admin_id,
            PasskeyChallenge.expires_at >= datetime.now(UTC),
        )
    )
    if result.rowcount != 1:
        await db.rollback()
        raise HTTPException(status_code=400, detail="Passkey challenge is invalid or expired")
    await db.commit()


@router.post("/login/options")
async def passkey_login_options(body: PasskeyOptionsRequest, request: Request, db: AsyncSession = Depends(get_db)):
    username = body.username.strip() if body.username else None
    admin = None
    passkeys = []
    if username:
        admin = (await db.execute(select(Admin).where(Admin.username == username))).scalar_one_or_none()
        try:
            require_passkey_account(_account_fact(admin))
        except PasskeyLoginDenied as exc:
            raise HTTPException(status_code=401, detail=str(exc)) from exc

        passkeys = (await db.execute(select(AdminPasskey).where(AdminPasskey.admin_id == admin.id))).scalars().all()
        if not passkeys:
            raise HTTPException(status_code=404, detail="No passkey is registered for this account")
    rp_id, _ = _rp_config(request)
    challenge = secrets.token_bytes(32)
    options = generate_authentication_options(
        rp_id=rp_id,
        challenge=challenge,
        allow_credentials=(
            [PublicKeyCredentialDescriptor(id=key.credential_id) for key in passkeys] if username else None
        ),
        user_verification=UserVerificationRequirement.PREFERRED,
    )
    # A blank username uses a discoverable credential, so keep the challenge
    # unscoped until the credential identifies the admin during verification.
    await _save_challenge(db, challenge, "login", admin.id if admin else None)
    return json.loads(options_to_json(options))


def _account_fact(admin: Admin | None) -> PasskeyAccount | None:
    if admin is None:
        return None
    return PasskeyAccount(admin.id, admin.status != AdminStatus.disabled)


def _signed_challenge(credential: dict) -> bytes:
    client_data = json.loads(base64.urlsafe_b64decode(credential["response"]["clientDataJSON"] + "=="))
    return base64.urlsafe_b64decode(client_data["challenge"] + "==")


class _PasskeyLoginProof:
    def __init__(self, request: Request, db: AsyncSession, username: str | None, credential: dict):
        self.request, self.db, self.username, self.credential = request, db, username, credential
        self.admin = None
        self.passkey = None

    async def named_account(self) -> PasskeyAccount | None:
        self.admin = (await self.db.execute(select(Admin).where(Admin.username == self.username))).scalar_one_or_none()
        return _account_fact(self.admin)

    async def select_credential(self, account_id: int | None) -> bool:
        query = select(AdminPasskey).where(AdminPasskey.credential_id == _credential_id(self.credential))
        if account_id is not None:
            query = query.where(AdminPasskey.admin_id == account_id)
        self.passkey = (await self.db.execute(query)).scalar_one_or_none()
        return self.passkey is not None

    async def credential_account(self) -> PasskeyAccount | None:
        self.admin = (
            await self.db.execute(select(Admin).where(Admin.id == self.passkey.admin_id))
        ).scalar_one_or_none()
        return _account_fact(self.admin)

    async def consume_challenge(self, account_id: int | None) -> None:
        self.challenge = _signed_challenge(self.credential)
        await _consume_challenge(self.db, self.challenge, "login", account_id)

    def verify(self) -> None:
        rp_id, origin = _rp_config(self.request)
        try:
            self.verified = verify_authentication_response(
                credential=self.credential,
                expected_challenge=self.challenge,
                expected_rp_id=rp_id,
                expected_origin=origin,
                credential_public_key=self.passkey.public_key,
                credential_current_sign_count=self.passkey.sign_count,
            )
        except INVALID_AUTHENTICATION_PROOF as exc:
            raise HTTPException(status_code=401, detail="Passkey verification failed") from exc

    async def commit_counter(self) -> None:
        self.passkey.sign_count = self.verified.new_sign_count
        await self.db.commit()

    async def issue_session(self) -> Token:
        return Token(access_token=await create_admin_token(self.admin.id, self.admin.username, self.admin.hashed_password))


@router.post("/login/verify", response_model=Token, dependencies=[Depends(prevent_credential_caching)])
async def passkey_login_verify(body: PasskeyAuthenticationRequest, request: Request, db: AsyncSession = Depends(get_db)):
    username = body.username.strip() if body.username else None
    proof = _PasskeyLoginProof(request, db, username, body.credential)
    try:
        return await authenticate_passkey(proof, named=bool(username))
    except PasskeyLoginDenied as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc


@router.post("/register/options")
async def passkey_register_options(
    request: Request, admin: AdminDetails = Depends(get_current_session), db: AsyncSession = Depends(get_db)
):
    db_admin = (await db.execute(select(Admin).where(Admin.id == admin.id))).scalar_one_or_none()
    if db_admin is None:
        raise HTTPException(status_code=400, detail="Passkeys are unavailable for this account")
    rp_id, _ = _rp_config(request)
    existing = (await db.execute(select(AdminPasskey).where(AdminPasskey.admin_id == db_admin.id))).scalars().all()
    challenge = secrets.token_bytes(32)
    options = generate_registration_options(
        rp_id=rp_id,
        rp_name="WayLane",
        user_name=db_admin.username,
        user_id=str(db_admin.id).encode(),
        user_display_name=db_admin.username,
        challenge=challenge,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.PREFERRED,
        ),
        exclude_credentials=[PublicKeyCredentialDescriptor(id=key.credential_id) for key in existing],
    )
    await _save_challenge(db, challenge, "register", db_admin.id)
    return json.loads(options_to_json(options))


class _PasskeyRegistrationProof:
    def __init__(self, request: Request, db: AsyncSession, admin_id: int, body: PasskeyRegistrationRequest):
        self.request, self.db, self.admin_id, self.body = request, db, admin_id, body

    async def consume_challenge(self, account_id: int) -> None:
        self.challenge = _signed_challenge(self.body.credential)
        await _consume_challenge(self.db, self.challenge, "register", account_id)

    def verify(self) -> None:
        rp_id, origin = _rp_config(self.request)
        try:
            self.verified = verify_registration_response(
                credential=self.body.credential,
                expected_challenge=self.challenge,
                expected_rp_id=rp_id,
                expected_origin=origin,
            )
        except INVALID_REGISTRATION_PROOF as exc:
            raise HTTPException(status_code=400, detail="Passkey registration failed") from exc

    async def commit_credential(self) -> None:
        self.db.add(AdminPasskey(
            admin_id=self.admin_id,
            credential_id=self.verified.credential_id,
            public_key=self.verified.credential_public_key,
            sign_count=self.verified.sign_count,
            name=self.body.name.strip() or "This device",
        ))
        await self.db.commit()


@router.post("/register/verify")
async def passkey_register_verify(
    body: PasskeyRegistrationRequest,
    request: Request,
    admin: AdminDetails = Depends(get_current_session),
    db: AsyncSession = Depends(get_db),
):
    db_admin = (await db.execute(select(Admin).where(Admin.id == admin.id))).scalar_one_or_none()
    if db_admin is None:
        raise HTTPException(status_code=400, detail="Passkeys are unavailable for this account")
    await register_passkey(_PasskeyRegistrationProof(request, db, db_admin.id, body), db_admin.id)
    return {"ok": True}


@router.post("/admins/{admin_id}/register/options")
async def admin_passkey_register_options(
    admin_id: int,
    request: Request,
    current_admin: AdminDetails = Depends(get_current_session),
    db: AsyncSession = Depends(get_db),
):
    target = await _authorize_target_admin(admin_id, current_admin, db, self_only=True)
    target_details = AdminDetails(id=target.id, username=target.username, status=target.status)
    return await passkey_register_options(request=request, admin=target_details, db=db)


@router.post("/admins/{admin_id}/register/verify")
async def admin_passkey_register_verify(
    admin_id: int,
    body: PasskeyRegistrationRequest,
    request: Request,
    current_admin: AdminDetails = Depends(get_current_session),
    db: AsyncSession = Depends(get_db),
):
    target = await _authorize_target_admin(admin_id, current_admin, db, self_only=True)
    target_details = AdminDetails(id=target.id, username=target.username, status=target.status)
    return await passkey_register_verify(body=body, request=request, admin=target_details, db=db)


def _credential_id(credential: dict) -> bytes:
    try:
        return base64.urlsafe_b64decode(credential["rawId"] + "==")
    except (KeyError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid passkey credential")
