"""An export requires live native proof for these exact private normalized credentials."""

from datetime import UTC, datetime
from unittest.mock import Mock
from uuid import UUID

import pytest

from app.blazecore_grants.domain import confirmed_grant

NOW = datetime(2026, 12, 17, tzinfo=UTC)
SUBJECT = UUID(int=1, version=4)
CREDENTIAL = str(UUID(int=2, version=4))
CAPABILITIES = frozenset({"access", "profile"})
NOW_SECONDS = int(NOW.timestamp())


def proof(**changes):
    return {"capabilities": CAPABILITIES, "lease_expires_at": str(NOW_SECONDS + 1),
            "proxy_settings": {"vless": {"id": CREDENTIAL}, "trojan": {"password": "discard-unused"}},
            "ports": {"vless": 1234}, "confirmed_credential_digest": "synthetic-digest", **changes}


def exact_counter(value):
    count = int(value)
    if count > 2**64 - 1:
        raise ValueError("outside uint64")
    return value


def confirm(row, *, parse=exact_counter, digest=lambda _: "synthetic-digest"):
    return confirmed_grant(row, SUBJECT, NOW, required=CAPABILITIES, exact_counter=parse, digest=digest)


def test_missing_capability_does_not_read_lease_or_private_credentials():
    parse, digest = Mock(), Mock()
    assert confirm({"capabilities": ["access"]}, parse=parse, digest=digest) is None
    parse.assert_not_called()
    digest.assert_not_called()


@pytest.mark.parametrize("lease", [None, "invalid", "18446744073709551616", str(NOW_SECONDS), str(NOW_SECONDS - 1)])
def test_bad_or_expired_lease_does_not_use_credentials_or_digest(lease):
    digest = Mock()
    assert confirm({"capabilities": CAPABILITIES, "lease_expires_at": lease}, digest=digest) is None
    digest.assert_not_called()


def test_genuinely_confirmed_live_lease_uses_only_bound_normalized_credentials():
    assert confirm(proof()) == {"subscription_uuid": str(SUBJECT), "credential_uuid": CREDENTIAL}
    assert confirm(proof(confirmed_credential_digest="older")) is None
    digest = Mock()
    assert confirm(proof(proxy_settings={"vless": {"id": str(SUBJECT)}}), digest=digest) is None
    digest.assert_not_called()
