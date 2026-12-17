"""Check bounded Xray hydration without persistence, external nodes, or credential telemetry."""

import asyncio
from unittest.mock import call, create_autospec
from uuid import UUID

import pytest

from app.xray_admission_projection.application import materialize
from app.xray_admission_projection.domain import (
    MAX_MANAGED_INBOUNDS,
    MAX_USERS_PER_INBOUND,
    MAX_XRAY_PAYLOAD_BYTES,
    Candidate,
    ManagedSubscriptionError,
    prepare_projection,
    project,
)
from app.xray_admission_projection.ports import AdmissionSource


def config():
    return {"inbounds": [{"tag": "managed", "protocol": "vless", "settings": {"clients": []}}],
            "outbounds": [{"protocol": "freedom"}]}


def candidate(n, *, key=2000):
    return Candidate("managed", UUID(int=n, version=4),
                     {"vless": {"id": str(UUID(int=key, version=4))}, "email": "not-a-technical-identity"})


def test_no_binding_preserves_same_object_and_never_loads_eligibility():
    async def run():
        source = create_autospec(AdmissionSource, instance=True)
        source.tags.return_value = []
        untouched = {"intentionally_not_a_projected_document": True}
        assert await materialize(source, "node", untouched) is untouched
        assert source.mock_calls == [call.tags("node"), call.observe("node", 0, 0, 0)]

    asyncio.run(run())


def test_managed_projection_copies_private_clients_and_logs_only_counts():
    async def run():
        source = create_autospec(AdmissionSource, instance=True)
        original = config()
        client = candidate(1)
        source.tags.return_value = ["managed"]
        source.eligible.return_value = [client]
        materialized = await materialize(source, "node", original)
        assert materialized["inbounds"][0]["settings"]["clients"] == [
            {"id": client.credentials["vless"]["id"], "email": str(client.subscription_uuid)},
        ]
        assert materialized is not original and materialized["outbounds"] is not original["outbounds"]
        assert original == config()
        assert "not-a-technical-identity" not in repr(client)
        assert source.mock_calls == [call.tags("node"), call.eligible(["managed"]), call.observe("node", 1, 1, 1)]

    asyncio.run(run())


@pytest.mark.parametrize("reason", ["manual clients", "duplicate tag", "too many tags", "unsupported"])
def test_invalid_public_baseline_fails_before_eligibility_or_event(reason):
    async def run():
        source = create_autospec(AdmissionSource, instance=True)
        source.tags.return_value = ["managed"]
        before = config()
        if reason == "manual clients":
            before["inbounds"][0]["settings"]["clients"] = [{"id": "fixture"}]
        elif reason == "duplicate tag":
            before["inbounds"].append(before["inbounds"][0])
        elif reason == "too many tags":
            source.tags.return_value *= MAX_MANAGED_INBOUNDS + 1
        else:
            before["inbounds"][0]["protocol"] = "socks"
        with pytest.raises(ManagedSubscriptionError):
            await materialize(source, "node", before)
        source.eligible.assert_not_awaited()
        source.observe.assert_not_called()

    asyncio.run(run())


def test_duplicate_opaque_credentials_fail_closed_without_mutating_original():
    before = config()
    with pytest.raises(ManagedSubscriptionError, match="Duplicate Xray credential"):
        project(prepare_projection(before, ["managed"]), [candidate(1), candidate(2)])
    assert before == config()


def test_candidate_client_and_payload_caps_fail_closed():
    before = config()
    with pytest.raises(ManagedSubscriptionError, match="eligible subscription bindings"):
        project(prepare_projection(before, ["managed"]),
                [candidate(1)] * (MAX_MANAGED_INBOUNDS * MAX_USERS_PER_INBOUND + 1))
    with pytest.raises(ManagedSubscriptionError, match="Too many subscriptions on one"):
        project(prepare_projection(before, ["managed"]),
                [candidate(i, key=3000 + i) for i in range(MAX_USERS_PER_INBOUND + 1)])
    large = {**before, "routing": {"empty-fixture": "x" * MAX_XRAY_PAYLOAD_BYTES}}
    with pytest.raises(ManagedSubscriptionError, match="payload exceeds"):
        project(prepare_projection(large, ["managed"]), [])
    assert before == config()
