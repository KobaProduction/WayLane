from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import UUID

import pytest

from app.subscription.application.public_access import PublicAccountMissing, require_public_access
from app.subscription.domain.public_access import DenialReason, PublicAccessDenied

UUID_1 = UUID(int=1)


def access_port(status, *, expired=False, limited=False, entitlement="active", local=True, remote=False):
    account = SimpleNamespace(status=status, is_expired=expired, is_limited=limited)
    port = Mock()
    port.resolve = AsyncMock(return_value=SimpleNamespace(uuid=UUID_1, entitlement=entitlement))
    port.load = AsyncMock(return_value=account)
    port.technical.side_effect = lambda value: value
    port.locally_allows.return_value = local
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
    port.locally_allows.assert_not_called()
    port.externally_allows.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(("entitlement", "local", "remote", "reason"), [
    ("payment_required", True, False, None),
    ("payment_required", False, True, None),
    ("payment_required", False, False, DenialReason.payment),
    ("expired", False, False, DenialReason.expiry),
    ("suspended", False, False, DenialReason.commercial),
])
async def test_fallback_is_consulted_only_after_a_current_local_commercial_denial(entitlement, local, remote, reason):
    port = access_port("active", entitlement=entitlement, local=local, remote=remote)
    if reason is None:
        assert await require_public_access(port) is port.load.return_value
    else:
        with pytest.raises(PublicAccessDenied) as exc:
            await require_public_access(port)
        assert exc.value.reason is reason
    port.load.assert_awaited_once_with(UUID_1)
    assert port.externally_allows.await_count == int(not local)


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
