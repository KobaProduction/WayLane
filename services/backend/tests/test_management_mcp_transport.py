"""MCP transport and IdP boundary using only a synthetic RFC 7662 provider."""

from contextlib import asynccontextmanager
from time import time
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, ValidationError

from app.management_mcp.adapters.tool_spec import ToolSpec
from app.management_mcp.adapters.transport_config import ManagementMcpSettings
from app.management_mcp.domain.access import Principal
from app.routers.management_mcp import install_management_mcp

BASE = "https://panel.example.test"
RESOURCE = BASE + "/mcp"
IDP = "https://idp.example.test"
CORE = "waylane:read:core:xray:1"
AUTH = {"Authorization": "Bearer synthetic-token", "Accept": "application/json, text/event-stream"}


def configuration(**changes):
    values = {
        "enabled": True,
        "resource_url": RESOURCE,
        "issuer_url": IDP,
        "introspection_url": IDP + "/introspect",
        "introspection_client_id": "waylane-resource-test",
        "introspection_client_secret": "fixture-only",
        "allowed_clients": ["client-test"],
    }
    return ManagementMcpSettings(**(values | changes))


class CoreQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str


async def inspect_core(principal: Principal, args: CoreQuery) -> dict:
    principal.require("read", "core", args.key)
    return {"core": args.key}


def claims():
    now = int(time())
    return {
        "active": True,
        "token_type": "Bearer",
        "iss": IDP,
        "aud": [RESOURCE],
        "iat": now - 20,
        "exp": now + 50,
        "client_id": "client-test",
        "sub": "synthetic-actor",
        "scope": f"waylane:mcp {CORE}",
    }


@asynccontextmanager
async def running_fixture():
    state = claims()
    introspections = []

    async def issuer(request):
        assert str(request.url) == IDP + "/introspect"
        assert request.headers["Authorization"].startswith("Basic ")
        assert parse_qs((await request.aread()).decode()) == {
            "token": ["synthetic-token"],
            "token_type_hint": ["access_token"],
        }
        introspections.append(request)
        return httpx.Response(200, json=state)

    app = FastAPI()
    spec = ToolSpec("inspect_core", "Inspect an authorized core", CoreQuery, inspect_core, (("read", "core"),))
    http_idp = httpx.AsyncClient(transport=httpx.MockTransport(issuer))
    install_management_mcp(app, configuration(), (spec,), introspection_client=http_idp)
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE) as http,
    ):
        yield http, state, introspections


def payload(method, **params):
    return {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}


@pytest.mark.asyncio
async def test_no_anonymous_initialize_list_or_call_and_protected_resource_discovery():
    async with running_fixture() as (http, _, introspections):
        for method in ("initialize", "tools/list", "tools/call"):
            response = await http.post("/mcp", headers={"Accept": AUTH["Accept"]}, json=payload(method))
            assert response.status_code == 401
            assert (
                'resource_metadata="' + BASE + "/.well-known/oauth-protected-resource/mcp" + '"'
                in response.headers["WWW-Authenticate"]
            )
            assert "Inspect an authorized core" not in response.text
        for method in ("GET", "DELETE"):
            assert (await http.request(method, "/mcp")).status_code == 401
        assert not introspections
        metadata = await http.get("/.well-known/oauth-protected-resource/mcp")
        assert metadata.json()["resource"] == RESOURCE and metadata.json()["authorization_servers"] == [IDP]


@pytest.mark.asyncio
async def test_scope_discovery_target_recheck_and_revocation():
    async with running_fixture() as (http, state, introspections):
        discovery = await http.post("/mcp", headers=AUTH, json=payload("tools/list"))
        assert [tool["name"] for tool in discovery.json()["result"]["tools"]] == ["inspect_core"]
        permitted = payload("tools/call", name="inspect_core", arguments={"key": "xray:1"})
        denied = payload("tools/call", name="inspect_core", arguments={"key": "xray:2"})
        assert (await http.post("/mcp", headers=AUTH, json=permitted)).json()["result"]["structuredContent"] == {
            "core": "xray:1"
        }
        assert (await http.post("/mcp", headers=AUTH, json=denied)).json()["result"]["isError"]
        state["scope"] = "waylane:mcp waylane:read:core:*"
        assert (await http.post("/mcp", headers=AUTH, json=payload("tools/list"))).json()["result"]["tools"] == []
        state["active"] = False
        assert (await http.post("/mcp", headers=AUTH, json=permitted)).status_code == 401
        assert len(introspections) == 5


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changes",
    [
        {"iss": "https://other.example.test"},
        {"aud": "https://other.example.test/mcp"},
        {"aud": [RESOURCE, "https://other.example.test/mcp"]},
        {"exp": 1},
        {"iat": 1},
        {"active": "true"},
        {"nbf": 4_000_000_000},
        {"client_id": "other-client"},
        {"sub": ""},
        {"token_type": "Refresh"},
        {"scope": []},
    ],
)
async def test_invalid_claims_fail_closed(changes):
    async with running_fixture() as (http, state, _):
        state.update(changes)
        assert (await http.post("/mcp", headers=AUTH, json=payload("tools/list"))).status_code == 401


@pytest.mark.asyncio
async def test_enabled_scope_origin_and_host_must_match():
    async with running_fixture() as (http, state, _):
        response = await http.post(
            "/mcp", headers={**AUTH, "Origin": "https://other.example.test"}, json=payload("tools/list")
        )
        assert response.status_code == 403
        response = await http.post("/mcp", headers={**AUTH, "Host": "other.example.test"}, json=payload("tools/list"))
        assert response.status_code == 421
        state["scope"] = CORE
        response = await http.post("/mcp", headers=AUTH, json=payload("tools/list"))
        assert response.status_code == 403 and "insufficient_scope" in response.headers["WWW-Authenticate"]


@pytest.mark.asyncio
async def test_disabled_has_no_route_or_public_metadata():
    app = FastAPI()
    install_management_mcp(app, ManagementMcpSettings(), ())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE) as http:
        assert (await http.post("/mcp", json=payload("tools/list"))).status_code == 404
        assert (await http.get("/.well-known/oauth-protected-resource/mcp")).status_code == 404


def test_settings_deny_unconfigured_or_noncanonical_provider():
    with pytest.raises(ValidationError):
        ManagementMcpSettings(enabled=True)
    for changes in (
        {"resource_url": BASE + "/wrong"},
        {"introspection_url": "https://other.example.test/i"},
        {"issuer_url": "http://idp.example.test"},
        {"allowed_clients": []},
    ):
        with pytest.raises(ValidationError):
            configuration(**changes)


def test_compose_defaults_leave_mcp_disabled(monkeypatch):
    for name in ("RESOURCE_URL", "ISSUER_URL", "INTROSPECTION_URL", "INTROSPECTION_CLIENT_ID",
                 "INTROSPECTION_CLIENT_SECRET"):
        monkeypatch.setenv("WAYLANE_MCP_" + name, "")
    monkeypatch.setenv("WAYLANE_MCP_ENABLED", "false")
    monkeypatch.setenv("WAYLANE_MCP_ALLOWED_CLIENTS", "[]")
    assert not ManagementMcpSettings().enabled
    monkeypatch.setenv("WAYLANE_MCP_ENABLED", "true")
    with pytest.raises(ValidationError):
        ManagementMcpSettings()


@pytest.mark.asyncio
async def test_panel_availability_is_owner_only_and_not_mcp_auth():
    from types import SimpleNamespace

    from app.routers import management_approvals as review

    app = FastAPI()
    app.include_router(review.capabilities)
    app.dependency_overrides[review.get_current_session] = lambda: SimpleNamespace(is_owner=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE) as http:
        path = "/api/management-capabilities"
        assert (await http.get(path)).status_code == 403
        app.dependency_overrides[review.get_current_session] = lambda: SimpleNamespace(is_owner=True)
        assert (await http.get(path)).json() == {"proposal_review": False}
        app.state.management_review_enabled = True
        assert (await http.get(path)).json() == {"proposal_review": True}
