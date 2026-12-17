"""Status transitions and reminder intent from explicit account writes."""
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock

from app.subscription.domain.account_edits import ExpiryEdit, QuotaEdit, expiry_edit, quota_edit


def test_expiry_edits_keep_hold_disabled_and_active_semantics() -> None:
    now = datetime(2026, 12, 17, tzinfo=UTC)
    clock = Mock(return_value=now)
    future = now + timedelta(hours=1)
    assert expiry_edit("expired", 0, entering_hold=False, clock=clock) == ExpiryEdit(None, "active", True)
    assert expiry_edit("active", future, entering_hold=True, clock=clock) == ExpiryEdit(None, "active", True)
    assert expiry_edit("disabled", future, entering_hold=False, clock=clock) == ExpiryEdit(future, "disabled", False)
    assert expiry_edit("expired", None, entering_hold=False, clock=clock) is None
    clock.assert_not_called()
    assert expiry_edit("active", now, entering_hold=False, clock=clock) == ExpiryEdit(now, "expired", False)
    assert expiry_edit("expired", future, entering_hold=False, clock=clock) == ExpiryEdit(future, "active", True)


def test_quota_mutation_restores_limit_without_overriding_expiry_or_hold() -> None:
    used = Mock(return_value=20)
    assert quota_edit("expired", 10, used) == QuotaEdit(10, "expired", False)
    assert quota_edit("on_hold", 0, used) == QuotaEdit(None, "on_hold", True)
    used.assert_not_called()
    assert quota_edit("active", 20, used) == QuotaEdit(20, "limited", False)
    assert quota_edit("limited", 30, used) == QuotaEdit(30, "active", True)
