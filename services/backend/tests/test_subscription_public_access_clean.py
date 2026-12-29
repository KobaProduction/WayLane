from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest

from app.subscription.application.public_access import PublicAccountMissing, require_public_access
from app.subscription.domain.public_access import DenialReason, PublicAccessDenied
from tests.database import isolated_url

UUID_1 = UUID(int=1)


def access_port(status, *, expired=False, limited=False, entitlement="active", local=True, remote=False):
    account = SimpleNamespace(status=status, is_expired=expired, is_limited=limited)
    port = Mock()
    port.resolve = AsyncMock(return_value=SimpleNamespace(
        uuid=UUID_1, entitlement=entitlement, entitlement_revision=0, policy_revision=0,
    ))
    port.load = AsyncMock(return_value=account)
    port.technical.side_effect = lambda value: value
    port.payment_required.return_value = not local
    port.externally_allows = AsyncMock(return_value=remote)
    return port


@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "expired", "limited", "reason"), [
    ("disabled", False, False, DenialReason.technical),
    ("expired", False, True, DenialReason.expiry),
    ("active", True, True, DenialReason.expiry),
    ("on_hold", False, True, DenialReason.quota),
    ("limited", False, False, DenialReason.quota),
])
async def test_provider_rejection_never_leaves_for_commercial_check(status, expired, limited, reason):
    port = access_port(status, expired=expired, limited=limited, local=False, remote=True)
    with pytest.raises(PublicAccessDenied) as exc:
        await require_public_access(port)
    assert exc.value.reason is reason
    port.payment_required.assert_not_called()
    port.externally_allows.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(("entitlement", "local", "remote", "reason"), [
    ("payment_required", True, False, None),
    ("payment_required", False, True, None),
    ("payment_required", False, False, DenialReason.payment),
    ("expired", False, True, DenialReason.expiry),
    ("suspended", False, True, DenialReason.commercial),
])
async def test_only_unpaid_standalone_subscriptions_consult_the_webhook(entitlement, local, remote, reason):
    port = access_port("active", entitlement=entitlement, local=local, remote=remote)
    if reason is None:
        assert await require_public_access(port) is port.load.return_value
    else:
        with pytest.raises(PublicAccessDenied) as exc:
            await require_public_access(port)
        assert exc.value.reason is reason
    port.load.assert_awaited_once_with(UUID_1)
    assert port.externally_allows.await_count == int(not local and entitlement == "payment_required")


@pytest.mark.asyncio
@pytest.mark.parametrize("revision", ["entitlement_revision", "policy_revision"])
async def test_core_payment_denial_is_final_even_with_owner_webhook(revision):
    port = access_port("active", entitlement="payment_required", local=False, remote=True)
    setattr(port.resolve.return_value, revision, 1)
    with pytest.raises(PublicAccessDenied) as exc:
        await require_public_access(port)
    assert exc.value.reason is DenialReason.payment
    port.externally_allows.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("unresolved", [False, True])
async def test_missing_credential_and_missing_row_preserve_distinct_public_failures(unresolved):
    port = access_port("active")
    if unresolved:
        port.resolve.return_value = None
    else:
        port.load.return_value = None
    with pytest.raises(PublicAccountMissing) as exc:
        await require_public_access(port)
    assert str(exc.value) == ("Subscription not found" if unresolved else "Not Found")
    assert port.load.await_count == int(not unresolved)
    port.externally_allows.assert_not_awaited()


def test_public_decisions_and_sql_admission_share_the_same_contract():
    from itertools import product

    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import Session

    from app.db.base import Base
    from app.db.models import Admin, AdminRole, Subscription, admin_subscription_settings
    from app.db.subscription_admission import admitted_entitlement
    from app.subscription.domain.entitlement import CommercialDecision, SubscriptionEntitlement, commercial_decision

    engine = create_engine(isolated_url(sync=True))
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        role = AdminRole(name="fixture")
        db.add(role)
        db.flush()
        for paid in (False, True):
            owner = Admin(username=f"owner-{paid}", hashed_password="fixture", role_id=role.id)
            db.add(owner)
            db.flush()
            db.execute(admin_subscription_settings.insert().values(
                admin_id=owner.id, payment_required=paid, device_enabled=False, config={},
            ))
            for state, er, pr in product(SubscriptionEntitlement, (0, 1), (0, 1)):
                row = Subscription(admin_id=owner.id, entitlement=state, entitlement_revision=er, policy_revision=pr)
                db.add(row)
                db.flush()
                decision = commercial_decision(state, entitlement_revision=er, policy_revision=pr, payment_required=paid)
                allowed = db.scalar(select(admitted_entitlement()).where(Subscription.uuid == row.uuid))
                assert allowed == (decision == CommercialDecision.ALLOW)
                if decision == CommercialDecision.CHECK_PAYMENT:
                    assert paid and state == "payment_required" and er == pr == 0
