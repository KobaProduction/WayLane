"""Admin-managed DNS-01 ACME accounts, issuance and renewal jobs."""

import uuid
from contextlib import contextmanager

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.acme_issuance import application
from app.acme_issuance.adapters import SqlAcmeDnsAccounts, SqlAcmeOrderCommands, account_metadata_query
from app.acme_issuance.adapters.dns import verify_cloudflare_account
from app.acme_issuance.adapters.runtime import due_orders, issue_order
from app.acme_issuance.domain import (
    AcmeError,
    DnsAccountConflict,
    DnsAccountInput,
    DnsAccountLinked,
    DnsAccountMissing,
    DnsAccountPatch,
    OrderActive,
    OrderConflict,
    OrderMissing,
    OrderRequest,
    TlsPresetMissing,
)
from app.db import get_db
from app.db.acme import acme_dns_accounts, acme_orders
from app.models.admin import AdminDetails
from app.tls_material.adapters.vault import decrypt_private_key
from app.tls_material.domain import TlsPresetError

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


@contextmanager
def _order_http():
    try:
        yield
    except AcmeError as exc:
        raise HTTPException(422, str(exc)) from exc
    except DnsAccountMissing as exc:
        raise HTTPException(404, "Cloudflare DNS account not found") from exc
    except TlsPresetMissing as exc:
        raise HTTPException(404, "TLS preset not found") from exc
    except OrderConflict as exc:
        raise HTTPException(409, "ACME order name or preset is already managed") from exc
    except OrderActive as exc:
        raise HTTPException(409, "Cannot remove an ACME order during issuance") from exc
    except OrderMissing as exc:
        raise HTTPException(404, "ACME order not found") from exc


@contextmanager
def _dns_http():
    try:
        yield
    except DnsAccountMissing as exc:
        raise HTTPException(404, "DNS account not found") from exc
    except DnsAccountConflict as exc:
        raise HTTPException(409, "DNS account name already exists") from exc
    except DnsAccountLinked as exc:
        raise HTTPException(409, "DNS account is used by an ACME order") from exc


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
    rows = (await db.execute(account_metadata_query().order_by(
        acme_dns_accounts.c.name, acme_dns_accounts.c.id
    ))).mappings().all()
    return [dict(row) for row in rows]


@router.post("/dns-accounts", status_code=201)
async def create_dns_account(
    body: DNSAccountInput,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    with _dns_http():
        return await application.create_dns_account(
            SqlAcmeDnsAccounts(db), str(uuid.uuid4()), DnsAccountInput(body.name, body.dns_token, body.zone_token),
        )


@router.patch("/dns-accounts/{account_id}")
async def update_dns_account(
    account_id: str,
    body: DNSAccountUpdate,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    # Null clears only the optional Zone Read credential; omitted values are retained.
    patch = DnsAccountPatch(body.name, body.dns_token, body.zone_token, "zone_token" in body.model_fields_set)
    with _dns_http():
        return await application.edit_dns_account(SqlAcmeDnsAccounts(db), account_id, patch)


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
    with _dns_http():
        await application.remove_dns_account(SqlAcmeDnsAccounts(db), account_id)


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
    request = OrderRequest(
        body.name, body.dns_account_id, body.email, body.domains, body.environment, body.auto_renew, body.preset_id,
    )
    with _order_http():
        order_id = await application.request_certificate(
            SqlAcmeOrderCommands(db), request, lambda: str(uuid.uuid4()),
            lambda identifier: background.add_task(issue_order, identifier),
        )
    return {"id": order_id, "status": "pending"}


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
    with _order_http():
        await application.change_auto_renew(SqlAcmeOrderCommands(db), order_id, body.auto_renew)
    return {"id": order_id, "auto_renew": body.auto_renew}


@router.post("/orders/{order_id}/renew", status_code=202)
async def renew_acme_certificate(
    order_id: str,
    background: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    with _order_http():
        await application.renew_certificate(
            SqlAcmeOrderCommands(db), order_id, lambda identifier: background.add_task(issue_order, identifier),
        )
    return {"id": order_id, "status": "queued"}


@router.post("/renew-due", status_code=202)
async def renew_due_certificates(
    background: BackgroundTasks,
    _: AdminDetails = Depends(require_owner),
):
    count = await application.enqueue_due(due_orders, lambda identifier: background.add_task(issue_order, identifier))
    return {"queued": count}


@router.delete("/orders/{order_id}", status_code=204)
async def remove_acme_order(
    order_id: str,
    db: AsyncSession = Depends(get_db),
    _: AdminDetails = Depends(require_owner),
):
    # Issued TLS presets and node bindings stay intact when unlinking automation.
    with _order_http():
        await application.unlink_order(SqlAcmeOrderCommands(db), order_id)
