"""Offline subscription-format diagnostic, never a request to a node or external service."""

import socket
from dataclasses import asdict
from uuid import UUID

import pytest
from pydantic import ValidationError

from app.management_mcp.adapters.render_diagnostic import (
    FIXTURE_CREDENTIAL,
    FIXTURE_HOST,
    RenderingInput,
    synthetic_format_probe,
)
from app.management_mcp.application.render_diagnostic import render_diagnostic
from app.management_mcp.domain.access import AccessDenied, Principal, ToolRejected
from app.management_mcp.domain.inspection import NodeReadiness, NodeView, SubscriptionAdmission

USER = UUID("72e2bf01-39db-4a63-a5ec-2d378f7f3b3e")
NODE = UUID("72e2bf01-39db-4a63-a5ec-2d378f7f3b3f")
SUB_GRANT = f"waylane:diagnose:subscription:{USER}"
NODE_GRANT = f"waylane:diagnose:node:{NODE}"


def principal(*scopes):
    return Principal("synthetic-issuer", "test-user", "test-client", frozenset(scopes))


class Records:
    def __init__(self, outcome):
        self.outcome = outcome
        self.checked = []

    async def admission(self, uid):
        self.checked.append(uid)
        return SubscriptionAdmission(uid, self.outcome) if self.outcome is not None else None

    async def readiness(self, uid):
        self.checked.append(uid)
        return NodeReadiness(NodeView(uid, "approved", None, True, False, False), False)


async def unavailable(_):
    pytest.fail("The formatter must not run when admission is denied or a grant is missing")


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", [SUB_GRANT, NODE_GRANT, f"waylane:read:subscription:{USER}"])
async def test_exact_grants_precede_any_data_access(scope):
    source = Records("local_gates_allow")
    with pytest.raises(AccessDenied):
        await render_diagnostic(source, unavailable, principal(scope), USER, NODE, "xray")
    assert source.checked == []


@pytest.mark.asyncio
@pytest.mark.parametrize("target", ["xray", "sing_box"])
async def test_real_formatters_run_without_network_or_disclosing_rendered_payload(monkeypatch, target):
    def forbid_network(*args, **kwargs):
        pytest.fail("A synthetic formatter may not resolve or contact any endpoint")

    monkeypatch.setattr(socket, "getaddrinfo", forbid_network)
    monkeypatch.setattr(socket.socket, "connect", forbid_network)
    context = Records("local_gates_allow")
    value = await render_diagnostic(
        context, synthetic_format_probe, principal(SUB_GRANT, NODE_GRANT), USER, NODE, target
    )
    assert context.checked == [USER, NODE]
    assert asdict(value) == {
        "format": target,
        "media_type": "application/json",
        "rendering": "passed",
        "local_admission": "local_gates_allow",
        "node_status": "approved",
        "node_heartbeat_fresh": False,
        "node_advertises_xray": True,
        "mode": "synthetic_render_preview",
        "assignment_verified": False,
        "live_verified": False,
    }
    assert not any(str(secret) in repr(value) for secret in (USER, NODE, FIXTURE_HOST, FIXTURE_CREDENTIAL))


@pytest.mark.asyncio
async def test_local_refusal_is_not_a_usable_render():
    denied = await render_diagnostic(
        Records("payment_required"),
        unavailable,
        principal(SUB_GRANT, NODE_GRANT),
        USER,
        NODE,
        "xray",
    )
    assert denied.rendering == "skipped_local_denial" and not denied.live_verified
    with pytest.raises(ToolRejected, match="not_found"):
        await render_diagnostic(Records(None), unavailable, principal(SUB_GRANT, NODE_GRANT), USER, NODE, "xray")


def test_no_supplied_target_or_unsupported_formatter():
    valid = {"node_uuid": str(NODE), "subscription_uuid": str(USER), "format": "xray"}
    for extra in ({"format": "wireguard"}, {"target": "https://payload.invalid"}, {"node_uuid": "unmanaged-node"}):
        with pytest.raises(ValidationError):
            RenderingInput(**(valid | extra))
