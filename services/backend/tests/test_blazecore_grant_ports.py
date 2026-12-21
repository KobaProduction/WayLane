"""BlazeCore's exact bound-group and private lease-grant projection contract."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import call, create_autospec
from uuid import UUID

from app.blazecore_grants.application import BlazeSyncAttempt, BlazeSyncKey, build_grants
from app.blazecore_grants.domain import LEASE_SECONDS, MAX_GRANTS, GrantCandidate, grant_projection
from app.blazecore_grants.ports import GrantCandidates

NOW = datetime(2026, 12, 17, tzinfo=UTC)


def test_lease_delivery_prioritizes_revocation_and_shortened_deadlines():
    key = BlazeSyncKey(1, "epoch", "original")
    sent = BlazeSyncAttempt(key, "1", 100, "receipt", (190, 185))
    assert not sent.needs_refresh(key, (191, 186), None, 104)
    assert sent.needs_refresh(key, (191, 186), None, 105)
    assert not sent.needs_refresh(key, (191, 186), "receipt", 129)
    assert sent.needs_refresh(key, (191, 186), "receipt", 130)
    assert sent.needs_refresh(key, (191, 184), "receipt", 101)
    changed = BlazeSyncKey(1, "epoch", "revoked")
    assert sent.needs_refresh(changed, (), None, 101)
    revoked = BlazeSyncAttempt(changed, "2", 101, "withdrawn", ())
    assert revoked.needs_refresh(changed, (), "receipt", 106)
    assert not revoked.needs_refresh(changed, (), "withdrawn", 200)


def key(index):
    return UUID(int=index, version=4)


def sample(subject, vless, *, vmess=None, trojan=None, until=None):
    settings = {"vless": {"id": str(key(vless))}}
    if vmess is not None:
        settings["vmess"] = {"id": str(key(vmess))}
    if trojan is not None:
        settings["trojan"] = {"password": trojan}
    return GrantCandidate(key(subject), settings, until)


def test_no_generation_bound_group_never_reads_private_credentials():
    async def run():
        store = create_autospec(GrantCandidates, instance=True)
        store.bound_group.return_value = None
        assert await build_grants(store, "fixture", 7, NOW, None) == []
        assert store.mock_calls == [call.bound_group("fixture", 7)]

    asyncio.run(run())


def test_lease_is_bounded_by_subscription_expiry_and_requested_protocols():
    async def run():
        store = create_autospec(GrantCandidates, instance=True)
        store.bound_group.return_value = 23
        soon = NOW + timedelta(seconds=13)
        store.eligible.return_value = [sample(1, 2000, vmess=2001, trojan="synthetic", until=soon.replace(tzinfo=None)),
                                       sample(2, 2002, until=NOW + timedelta(hours=4))]
        grants = await build_grants(store, "fixture", 7, NOW, {"vmess"})
        assert store.mock_calls == [call.bound_group("fixture", 7), call.eligible(23, NOW, MAX_GRANTS + 1)]
        assert grants == [
            {"subscription_uuid": str(key(1)), "credential_uuid": str(key(2000)),
             "credentials": [{"protocol": "vmess", "uuid": str(key(2001))}], "expires_at": str(int(soon.timestamp()))},
            {"subscription_uuid": str(key(2)), "credential_uuid": str(key(2002)),
             "expires_at": str(int(NOW.timestamp()) + LEASE_SECONDS)},
        ]
        assert "synthetic" not in repr(store.eligible.return_value[0])

    asyncio.run(run())


def test_duplicate_opaque_credentials_fail_closed_for_the_entire_group():
    first = sample(1, 2_000, trojan="synthetic")
    assert grant_projection([first, sample(3, 2_000)], NOW, None) == []
    second = sample(2, 2_001, trojan="synthetic")
    assert grant_projection([first, second], NOW, {"trojan"}) == []
    assert len(grant_projection([first, second], NOW, set())) == 2


def test_subject_uuid_cannot_double_as_credential_and_now_is_exclusive():
    valid = sample(6, 2_000)
    grants = grant_projection([sample(1, 1), sample(2, 2_001, until=NOW), valid], NOW, None)
    assert [g["subscription_uuid"] for g in grants] == [str(key(6))]


def test_total_and_vmess_limits_fail_closed_not_truncated():
    assert grant_projection([sample(1, 2_000)] * (MAX_GRANTS + 1), NOW, None) == []
    eligible = [sample(i, 2_000 + i, vmess=4_000 + i) for i in range(1, 258)]
    assert len(grant_projection(eligible[:-1], NOW, {"vmess"})) == 256
    assert grant_projection(eligible, NOW, {"vmess"}) == []
