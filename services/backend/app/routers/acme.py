"""Admin-managed DNS-01 ACME accounts, issuance and renewal jobs."""

import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.db.acme import acme_dns_accounts, acme_orders
from app.db.tls import tls_presets
from app.models.admin import AdminDetails
from app.operation.acme import (
    AcmeError,
    due_orders,
    issue_order,
    normalize_domains,
    validate_email,
)
from app.operation.acme_dns import verify_cloudflare_account
from app.operation.tls_presets import TlsPresetError, decrypt_private_key, encrypt_private_key

from .authentication import require_owner

router = APIRouter(tags=["ACME"], prefix="/api/acme")


class DNSAccountFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    @field_validator("name", "dns_token", "zone_token", mode="before", check_fields=False)
    @classmethod
    def normalize_field(cls, value):
        if not isinstance(value, str):
            return value
        if any(char in value for char in ("\r", "\n", "\x00")):
            raise ValueError("Line separators are not allowed")
        return value.strip()


class DNSAccountInput(DNSAccountFields):
    name: str = Field(min_length=1, max_length=120)
    dns_token: str = Field(min_length=10, max_length=2048, repr=False)
    zone_token: str | None = Field(default=None, min_length=10, max_length=2048, repr=False)


class DNSAccountUpdate(DNSAccountFields):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    dns_token: str | None = Field(default=None, min_length=10, max_length=2048, repr=False)
    zone_token: str | None = Field(default=None, min_length=10, max_length=2048, repr=False)

    @model_validator(mode="after")
    def validate_changes(self):
        if not self.model_fields_set:
            raise ValueError("Specify at least one change")
        if any(getattr(self, field) is None for field in ("name", "dns_token") if field in self.model_fields_set):
            raise ValueError("Account name and DNS token cannot be removed")
        return self


class ACMEOrderInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    dns_account_id: str
    email: str
    domains: list[str]
    environment: str = "staging"
    auto_renew: bool = True
    preset_id: str | None = None


class ACMEOrderSettings(BaseModel):
    auto_renew: bool


def _account_metadata_query():
    # Select only metadata: encrypted secrets do not enter the list response.
    linked_orders = select(func.count(acme_orders.c.id)).where(
        acme_orders.c.dns_account_id == acme_dns_accounts.c.id
    ).correlate(acme_dns_accounts).scalar_subquery()
    return select(
        acme_dns_accounts.c.id,
        acme_dns_accounts.c.name,
        acme_dns_accounts.c.provider,
        acme_dns_accounts.c.created_at,
        acme_dns_accounts.c.encrypted_dns_token.is_not(None).label("dns_token_configured"),
        acme_dns_accounts.c.encrypted_zone_token.is_not(None).label("zone_token_configured"),
        linked_orders.label("order_count"),
    )


async def _account_metadata(db: AsyncSession, account_id: str) -> dict:
    row = (await db.execute(_account_metadata_query().where(
        acme_dns_accounts.c.id == account_id
    ))).mappings().one_or_none()
    if row is None:
        raise HTTPException(404, "DNS account not found")
    return dict(row)


def _safe_order(row) -> dict:
    return {
        name: row[name]
        for name in (
            "id", "name", "preset_id", "dns_account_id", "email", "domains",
            "environment", "auto_renew", "status", "last_error",
            "last_attempt_at", "next_renewal_at", "created_at",
        )
    }


@router.get("/dns-accounts")
async def list_dns_accounts(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    rows = (await db.execute(_account_metadata_query().order_by(
        acme_dns_accounts.c.name, acme_dns_accounts.c.id
    ))).mappings().all()
    return [dict(row) for row in rows]


@router.post("/dns-accounts", status_code=201)
async def create_dns_account(
    body: DNSAccountInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    try:
        entry = {
            "id": str(uuid.uuid4()), "name": body.name.strip(),
            "provider": "cloudflare",
            "encrypted_dns_token": encrypt_private_key(body.dns_token.strip()),
            "encrypted_zone_token": encrypt_private_key(body.zone_token.strip()) if body.zone_token else None,
        }
        await db.execute(insert(acme_dns_accounts).values(**entry))
        await db.commit()
        return await _account_metadata(db, entry["id"])
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "DNS account name already exists") from exc


@router.patch("/dns-accounts/{account_id}")
async def update_dns_account(
    account_id: str,
    body: DNSAccountUpdate,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    # Omitted fields preserve the current value; null explicitly clears only
    # the optional Zone Read token. Never return the previous credential.
    changes = {}
    if "name" in body.model_fields_set:
        changes["name"] = body.name
    if "dns_token" in body.model_fields_set:
        changes["encrypted_dns_token"] = encrypt_private_key(body.dns_token)
    if "zone_token" in body.model_fields_set:
        changes["encrypted_zone_token"] = encrypt_private_key(body.zone_token) if body.zone_token else None
    try:
        result = await db.execute(update(acme_dns_accounts).where(
            acme_dns_accounts.c.id == account_id
        ).values(**changes))
        if result.rowcount == 0:
            raise HTTPException(404, "DNS account not found")
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "DNS account name already exists") from exc
    return await _account_metadata(db, account_id)


@router.post("/dns-accounts/{account_id}/verify")
async def verify_dns_account(
    account_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    row = (await db.execute(select(
        acme_dns_accounts.c.encrypted_dns_token,
        acme_dns_accounts.c.encrypted_zone_token,
    ).where(acme_dns_accounts.c.id == account_id))).mappings().one_or_none()
    if row is None:
        raise HTTPException(404, "DNS account not found")
    # Release the read transaction before the bounded provider request.
    await db.rollback()
    try:
        dns_token = decrypt_private_key(row["encrypted_dns_token"])
        zone_token = decrypt_private_key(row["encrypted_zone_token"]) if row["encrypted_zone_token"] else None
    except TlsPresetError as exc:
        raise HTTPException(409, "Stored DNS credential cannot be decrypted") from exc
    return await verify_cloudflare_account(dns_token, zone_token)


@router.delete("/dns-accounts/{account_id}", status_code=204)
async def remove_dns_account(
    account_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    try:
        # The foreign key also protects against a concurrently created order.
        result = await db.execute(delete(acme_dns_accounts).where(
            acme_dns_accounts.c.id == account_id,
            ~select(acme_orders.c.id).where(acme_orders.c.dns_account_id == account_id).exists(),
        ))
        if result.rowcount == 0:
            await _account_metadata(db, account_id)
            raise HTTPException(409, "DNS account is used by an ACME order")
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "DNS account is used by an ACME order") from exc


@router.get("/orders")
async def list_acme_orders(
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    rows = (await db.execute(select(acme_orders).order_by(acme_orders.c.created_at.desc()))).mappings().all()
    return [_safe_order(row) for row in rows]


@router.post("/orders", status_code=202)
async def request_acme_certificate(
    body: ACMEOrderInput,
    background: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    if body.environment not in ("staging", "production"):
        raise HTTPException(422, "Choose staging or production")
    try:
        domains = normalize_domains(body.domains)
        email = validate_email(body.email)
    except AcmeError as exc:
        raise HTTPException(422, str(exc)) from exc
    account = (await db.execute(
        select(acme_dns_accounts.c.id).where(acme_dns_accounts.c.id == body.dns_account_id)
    )).scalar_one_or_none()
    if not account:
        raise HTTPException(404, "Cloudflare DNS account not found")
    if body.preset_id:
        preset = (await db.execute(
            select(tls_presets.c.id).where(tls_presets.c.id == body.preset_id)
        )).scalar_one_or_none()
        if not preset:
            raise HTTPException(404, "TLS preset not found")
    entry = {
        "id": str(uuid.uuid4()), "name": body.name.strip(), "dns_account_id": body.dns_account_id,
        "email": email, "domains": domains, "environment": body.environment,
        "auto_renew": body.auto_renew, "preset_id": body.preset_id,
        "status": "pending",
    }
    try:
        await db.execute(insert(acme_orders).values(**entry))
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "ACME order name or preset is already managed") from exc
    background.add_task(issue_order, entry["id"])
    return {"id": entry["id"], "status": "pending"}


@router.get("/orders/{order_id}")
async def get_acme_order(
    order_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    row = (await db.execute(select(acme_orders).where(acme_orders.c.id == order_id))).mappings().first()
    if row is None:
        raise HTTPException(404, "ACME order not found")
    return _safe_order(row)


@router.patch("/orders/{order_id}")
async def update_acme_settings(
    order_id: str,
    body: ACMEOrderSettings,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    row = (await db.execute(select(acme_orders.c.id).where(acme_orders.c.id == order_id))).first()
    if not row:
        raise HTTPException(404, "ACME order not found")
    await db.execute(update(acme_orders).where(acme_orders.c.id == order_id).values(auto_renew=body.auto_renew))
    await db.commit()
    return {"id": order_id, "auto_renew": body.auto_renew}


@router.post("/orders/{order_id}/renew", status_code=202)
async def renew_acme_certificate(
    order_id: str,
    background: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    row = (await db.execute(select(acme_orders.c.id).where(acme_orders.c.id == order_id))).first()
    if not row:
        raise HTTPException(404, "ACME order not found")
    background.add_task(issue_order, order_id)
    return {"id": order_id, "status": "queued"}


@router.post("/renew-due", status_code=202)
async def renew_due_certificates(
    background: BackgroundTasks,
    _: AdminDetails = Depends(require_owner),
):
    ids = await due_orders()
    for order_id in ids:
        background.add_task(issue_order, order_id)
    return {"queued": len(ids)}


@router.delete("/orders/{order_id}", status_code=204)
async def remove_acme_order(
    order_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    # Conditional deletion cannot race a worker claiming the order.
    result = await db.execute(delete(acme_orders).where(
        acme_orders.c.id == order_id,
        acme_orders.c.status != "running",
    ))
    if result.rowcount == 0:
        row = await db.scalar(select(acme_orders.c.id).where(acme_orders.c.id == order_id))
        if row is not None:
            raise HTTPException(409, "Cannot remove an ACME order during issuance")
        raise HTTPException(404, "ACME order not found")
    await db.commit()
    # Issued TLS presets and node bindings stay intact when unlinking automation.
