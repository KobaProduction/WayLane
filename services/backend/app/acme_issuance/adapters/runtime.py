"""Compose the persistent ACME issue and renewal entry points."""

from datetime import UTC, datetime
from uuid import uuid4

from app.acme_issuance.adapters import LegoIssuer, SqlAcmeIssuanceStore
from app.acme_issuance.adapters.lego import _run_lego
from app.acme_issuance.application import Issuance, issue_due
from app.db import GetDB


def _issuance() -> Issuance:
    return Issuance(SqlAcmeIssuanceStore(GetDB), LegoIssuer(_run_lego), lambda: datetime.now(UTC), lambda: str(uuid4()))


async def issue_order(order_id: str) -> None:
    """One issued order at a time; status is persistent for the frontend."""
    await _issuance().issue(order_id)


async def due_orders() -> list[str]:
    """Select due renewals, abandoned first issues and expired leases."""
    return await _issuance().due()


async def run_due_once() -> int:
    return await issue_due(due_orders, issue_order)
