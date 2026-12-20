"""SQL, vault and process adapters for ACME orders."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import datetime

from sqlalchemy import and_, delete, func, insert, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.acme_issuance.domain import (
    AcmeError,
    Claim,
    DnsAccountConflict,
    DnsAccountInput,
    DnsAccountLinked,
    DnsAccountPatch,
    DueSelection,
    IssuanceInputs,
    IssuedCertificate,
    LockedOrder,
    OrderConflict,
    PendingOrder,
    PresetRevision,
    normalize_domains,
)
from app.db.acme import acme_dns_accounts, acme_orders
from app.db.base import begin_immediate_if_sqlite
from app.db.tls import tls_presets
from app.tls_material.adapters.pems import validate_certificate_pair
from app.tls_material.adapters.refresh import certificate_refresh
from app.tls_material.adapters.vault import decrypt_private_key, encrypt_private_key


class LegoIssuer:
    def __init__(self, run: Callable[..., tuple[str, str, str]]) -> None:
        self.run = run

    async def obtain(self, inputs: IssuanceInputs) -> IssuedCertificate:
        credentials = decrypt_private_key(inputs.encrypted_dns_token)
        zone_token = decrypt_private_key(inputs.encrypted_zone_token) if inputs.encrypted_zone_token else None
        cert, key, new_state = await asyncio.to_thread(
            self.run,
            order_id=inputs.order_id,
            email=inputs.email,
            domains=normalize_domains(inputs.domains),
            environment=inputs.environment,
            dns_token=credentials,
            zone_token=zone_token,
            encrypted_state=inputs.encrypted_lego_state,
        )
        info = validate_certificate_pair(cert, key)
        return IssuedCertificate(cert, key, new_state, **info)


type StageCertificateRefresh = Callable[[AsyncSession, str, datetime], Awaitable[None]]


async def stage_certificate_refresh(db: AsyncSession, preset_id: str, at: datetime) -> None:
    await certificate_refresh(db).stage(preset_id, at)


def _claimable_order(claim: Claim):
    return or_(
        acme_orders.c.status != "running",
        acme_orders.c.lease_until.is_(None),
        acme_orders.c.lease_until < claim.started_at,
    )


class SqlAcmeIssuanceStore:
    def __init__(
        self, sessions: Callable[[], AbstractAsyncContextManager[AsyncSession]],
        refresh: StageCertificateRefresh = stage_certificate_refresh,
    ) -> None:
        self.sessions = sessions
        self.refresh = refresh

    async def claim(self, claim: Claim) -> bool:
        async with self.sessions() as db:
            claimed = await db.execute(
                update(acme_orders)
                .where(
                    acme_orders.c.id == claim.order_id,
                    _claimable_order(claim),
                )
                .values(
                    status="running", last_error=None, last_attempt_at=claim.started_at,
                    lease_until=claim.expires_at, lease_token=claim.token,
                )
                .returning(acme_orders.c.id)
            )
            if claimed.first() is None:
                return False
            await db.commit()
            return True

    async def read_attempt(self, order_id: str) -> IssuanceInputs:
        async with self.sessions() as db:
            order = (await db.execute(select(acme_orders).where(acme_orders.c.id == order_id))).mappings().one()
            dns = (await db.execute(
                select(acme_dns_accounts).where(acme_dns_accounts.c.id == order["dns_account_id"])
            )).mappings().one()
        return IssuanceInputs(
            order_id, order["name"], order["email"], order["domains"], order["environment"],
            dns["encrypted_dns_token"], dns["encrypted_zone_token"], order["encrypted_lego_state"],
        )

    @asynccontextmanager
    async def publication(self) -> AsyncIterator[SqlAcmePublisher]:
        async with self.sessions() as db:
            yield SqlAcmePublisher(db, self.refresh)

    async def fail_if_claimed(self, claim: Claim, message: str, retry_at: datetime) -> None:
        async with self.sessions() as db:
            await db.execute(update(acme_orders).where(
                acme_orders.c.id == claim.order_id,
                acme_orders.c.status == "running",
                acme_orders.c.lease_token == claim.token,
            ).values(
                status="error", last_error=message,
                lease_until=None, lease_token=None, next_renewal_at=retry_at,
            ))
            await db.commit()

    async def due_orders(self, selection: DueSelection) -> list[str]:
        async with self.sessions() as db:
            stmt = (
                select(acme_orders.c.id)
                .where(or_(
                    and_(acme_orders.c.status == "pending", acme_orders.c.created_at <= selection.pending_before),
                    and_(acme_orders.c.status == "running", acme_orders.c.lease_until < selection.now),
                    and_(
                        acme_orders.c.auto_renew.is_(True),
                        acme_orders.c.status.in_(selection.renewal_statuses),
                        acme_orders.c.next_renewal_at <= selection.now,
                    ),
                ))
                .order_by(acme_orders.c.created_at, acme_orders.c.id)
                .limit(selection.limit)
            )
            return list((await db.scalars(stmt)).all())


def _preset_values(certificate: IssuedCertificate) -> dict[str, object]:
    return {
        "certificate_pem": certificate.certificate_pem,
        "encrypted_private_key": encrypt_private_key(certificate.private_key),
        "fingerprint_sha256": certificate.fingerprint_sha256,
        "subject": certificate.subject,
        "not_after": certificate.not_after,
    }


class SqlAcmePublisher:
    def __init__(self, db: AsyncSession, refresh: StageCertificateRefresh = stage_certificate_refresh) -> None:
        self.db = db
        self.refresh = refresh

    async def lock_order(self, order_id: str) -> LockedOrder | None:
        # Fence publication before changing the shared TLS preset or the order.
        await begin_immediate_if_sqlite(self.db)
        current = (await self.db.execute(
            select(acme_orders).where(acme_orders.c.id == order_id).with_for_update()
        )).mappings().first()
        if current is None:
            return None
        return LockedOrder(current["status"], current["lease_token"], current["preset_id"])

    async def preset_revision(self, preset_id: str) -> PresetRevision:
        previous = (await self.db.execute(
            select(tls_presets.c.fingerprint_sha256, tls_presets.c.revision)
            .where(tls_presets.c.id == preset_id).with_for_update()
        )).mappings().one()
        return PresetRevision(previous["fingerprint_sha256"], previous["revision"])

    async def create_preset(self, preset_id: str, name: str, certificate: IssuedCertificate) -> None:
        await self.db.execute(insert(tls_presets).values(
            id=preset_id, name=name, **_preset_values(certificate),
        ))

    async def rotate_preset(
        self, preset_id: str, revision: int, updated_at: datetime, certificate: IssuedCertificate
    ) -> None:
        changed = await self.db.execute(update(tls_presets).where(
            tls_presets.c.id == preset_id, tls_presets.c.revision == revision - 1,
        ).values(revision=revision, updated_at=updated_at, **_preset_values(certificate)))
        if changed.rowcount != 1:
            raise AcmeError("TLS preset changed during ACME publication; retry issuance")

    async def stage_ready(self, order_id: str, preset_id: str, encrypted_state: str, renew_at: datetime) -> None:
        await self.db.execute(
            update(acme_orders).where(acme_orders.c.id == order_id).values(
                status="ready", preset_id=preset_id, encrypted_lego_state=encrypted_state,
                last_error=None, lease_until=None, lease_token=None, next_renewal_at=renew_at,
            )
        )

    async def commit(self) -> None:
        await self.db.commit()

    async def stage_refresh(self, preset_id: str, at: datetime) -> None:
        await self.refresh(self.db, preset_id, at)


class SqlAcmeOrderCommands:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def dns_account_exists(self, account_id: str) -> bool:
        account = (await self.db.execute(
            select(acme_dns_accounts.c.id).where(acme_dns_accounts.c.id == account_id)
        )).scalar_one_or_none()
        return bool(account)

    async def preset_exists(self, preset_id: str) -> bool:
        preset = (await self.db.execute(
            select(tls_presets.c.id).where(tls_presets.c.id == preset_id)
        )).scalar_one_or_none()
        return bool(preset)

    async def commit_pending(self, pending: PendingOrder) -> None:
        body = pending.request
        try:
            await self.db.execute(insert(acme_orders).values(
                id=pending.id, name=body.name, dns_account_id=body.dns_account_id,
                email=body.email, domains=body.domains, environment=body.environment,
                auto_renew=body.auto_renew, preset_id=body.preset_id, status="pending",
            ))
            await self.db.commit()
        except IntegrityError as exc:
            await self.db.rollback()
            raise OrderConflict from exc

    async def order_exists(self, order_id: str) -> bool:
        return bool((await self.db.execute(select(acme_orders.c.id).where(acme_orders.c.id == order_id))).first())

    async def update_auto_renew(self, order_id: str, enabled: bool) -> None:
        await self.db.execute(update(acme_orders).where(acme_orders.c.id == order_id).values(auto_renew=enabled))

    async def remove_if_inactive(self, order_id: str) -> bool:
        # Conditional deletion cannot race a worker claiming the order.
        result = await self.db.execute(delete(acme_orders).where(
            acme_orders.c.id == order_id,
            acme_orders.c.status != "running",
        ))
        return result.rowcount != 0

    async def commit(self) -> None:
        await self.db.commit()


def account_metadata_query():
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


class SqlAcmeDnsAccounts:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def metadata(self, account_id: str) -> dict[str, object] | None:
        row = (await self.db.execute(account_metadata_query().where(
            acme_dns_accounts.c.id == account_id
        ))).mappings().one_or_none()
        return dict(row) if row is not None else None

    async def create(self, account_id: str, data: DnsAccountInput) -> None:
        try:
            entry = {
                "id": account_id, "name": data.name.strip(), "provider": "cloudflare",
                "encrypted_dns_token": encrypt_private_key(data.dns_token.strip()),
                "encrypted_zone_token": encrypt_private_key(data.zone_token.strip()) if data.zone_token else None,
            }
            await self.db.execute(insert(acme_dns_accounts).values(**entry))
            await self.db.commit()
        except IntegrityError as exc:
            await self.db.rollback()
            raise DnsAccountConflict from exc

    async def edit(self, account_id: str, patch: DnsAccountPatch) -> bool:
        changes = {}
        if patch.name is not None:
            changes["name"] = patch.name
        if patch.dns_token is not None:
            changes["encrypted_dns_token"] = encrypt_private_key(patch.dns_token)
        if patch.replace_zone_token:
            changes["encrypted_zone_token"] = encrypt_private_key(patch.zone_token) if patch.zone_token else None
        try:
            result = await self.db.execute(update(acme_dns_accounts).where(
                acme_dns_accounts.c.id == account_id
            ).values(**changes))
            if result.rowcount == 0:
                return False
            await self.db.commit()
            return True
        except IntegrityError as exc:
            await self.db.rollback()
            raise DnsAccountConflict from exc

    async def remove_if_unlinked(self, account_id: str) -> bool:
        try:
            result = await self.db.execute(delete(acme_dns_accounts).where(
                acme_dns_accounts.c.id == account_id,
                ~select(acme_orders.c.id).where(acme_orders.c.dns_account_id == account_id).exists(),
            ))
            return result.rowcount != 0
        except IntegrityError as exc:
            await self.db.rollback()
            raise DnsAccountLinked from exc

    async def commit(self) -> None:
        # The foreign key also protects against a concurrently created order.
        try:
            await self.db.commit()
        except IntegrityError as exc:
            await self.db.rollback()
            raise DnsAccountLinked from exc
