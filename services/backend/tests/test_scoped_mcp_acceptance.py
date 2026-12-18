"""Independent protocol helpers for WayLane's isolated, synthetic SDK acceptance."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import socket
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from secrets import token_urlsafe
from time import time
from urllib.parse import parse_qs
from uuid import UUID, uuid4

import httpx
import httpx2
import pytest
import uvicorn
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from sqlalchemy import func, insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.admin_access.adapters.session_tokens import create_admin_token
from app.blazecore_control.domain.release import BLAZE_STABLE_IMAGE, blaze_pilot_config
from app.blazecore_native_gate.adapters.document import BLAZE_DOCUMENT_CAPABILITY
from app.blazecore_profile.domain import BLAZE_SWAP_CAPABILITY
from app.core_configs_catalog.adapters import repository
from app.core_configs_catalog.domain.editor_controls import editor_controls
from app.credential_material.adapters import signing_key
from app.db.base import Base, get_db
from app.db.crud.api_key import insert_key_record
from app.db.models import (
    JWT,
    Admin,
    AdminRole,
    Subscription,
    blazecore_apply_plans,
    management_mcp_proposals,
    node_agent_blazecore_desired,
    node_agent_blazecore_profiles,
    node_agent_registrations,
)
from app.management_mcp.adapters import change_tools, inspection_tools, render_diagnostic
from app.management_mcp.adapters.transport_config import CONNECT_SCOPE, ManagementMcpSettings
from app.models.admin import hash_password
from app.routers import admin, management_approvals
from app.routers.management_mcp import install_management_mcp
from tests.core_editor_fixtures import append_modern_entries, modern_draft, read_modern_entries
from tests.test_blazecore_native_editor import CAPABILITIES
from tests.test_saved_blazecore_protected_json import listener

RESOURCE = "https://waylane-fixture.invalid/mcp"
ISSUER = "https://issuer-fixture.invalid/"
INTROSPECTION = "https://issuer-fixture.invalid/introspect"
PATH = "/mcp"
METADATA = "/.well-known/oauth-protected-resource/mcp"
CONTENT = "application/json, text/event-stream"


class FixtureIssuer:
    """Entirely synthetic RFC 7662 responses; mock transport performs no network I/O."""

    def __init__(self) -> None:
        self.states: dict[str, dict] = {}
        self.reads = 0

    def issue(
        self,
        subject: str,
        scopes: tuple[str, ...],
        *,
        audience: str = RESOURCE,
        expires_delta: int = 120,
        client_id: str = "waylane-fixture-client",
    ) -> str:
        now = int(time())
        token = token_urlsafe(27)
        self.states[token] = {
            "active": True, "token_type": "Bearer", "iss": ISSUER, "aud": audience,
            "client_id": client_id, "sub": subject,
            "iat": now - 60, "exp": now + expires_delta, "scope": " ".join(scopes),
        }
        return token

    def introspect(self, req: httpx.Request) -> httpx.Response:
        self.reads += 1
        assert req.method == "POST" and str(req.url) == INTROSPECTION
        assert req.headers.get("Authorization", "").startswith("Basic ")
        token = parse_qs(req.content.decode("ascii")).get("token", [""])[0]
        return httpx.Response(200, json=self.states.get(token, {"active": False}))

    @asynccontextmanager
    async def client(self) -> AsyncIterator[httpx.AsyncClient]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(self.introspect), trust_env=False) as client:
            yield client


class FixtureServer(uvicorn.Server):
    @contextmanager
    def capture_signals(self):
        yield


@asynccontextmanager
async def loopback(app) -> AsyncIterator[str]:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        server = FixtureServer(uvicorn.Config(app, lifespan="on", access_log=False, log_level="warning"))
        running = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(12):
                while not server.started:
                    await asyncio.sleep(.025)
                    if running.done():
                        await running
                        raise RuntimeError("The isolated management MCP listener did not start")
            yield f"http://127.0.0.1:{port}"
        finally:
            server.should_exit = True
            try:
                await asyncio.wait_for(running, 12)
            except TimeoutError:
                running.cancel()
                raise


@asynccontextmanager
async def sdk(origin: str, bearer: str) -> AsyncIterator[ClientSession]:
    async with (
        httpx2.AsyncClient(
            headers={"Host": "waylane-fixture.invalid", "Authorization": f"Bearer {bearer}"},
            trust_env=False,
            timeout=10,
        ) as client,
        streamable_http_client(origin + PATH, http_client=client) as (read, write),
        ClientSession(read, write, read_timeout_seconds=10) as session,
    ):
        init = await session.initialize()
        assert init.server_info.name and init.capabilities.tools is not None
        yield session


async def check_pre_schema(origin: str, tokens: tuple[str | None, ...]) -> None:
    async with httpx.AsyncClient(base_url=origin, headers={"Host": "waylane-fixture.invalid"}, trust_env=False, timeout=10) as client:
        for token in tokens:
            headers = {"Accept": CONTENT}
            if token:
                headers["Authorization"] = f"Bearer {token}"
            negotiation = {
                "jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": {"protocolVersion": "2025-11-25", "capabilities": {},
                           "clientInfo": {"name": "waylane-fixture", "version": "1"}},
            }
            for message in (negotiation, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}):
                result = await client.post(PATH, json=message, headers=headers)
                assert result.status_code == 401
                assert result.headers["www-authenticate"].lower().startswith("bearer")
                assert not any(term in result.text for term in ('"tools"', '"capabilities"', '"inputSchema"'))
        metadata = await client.get(METADATA)
        assert metadata.status_code == 200 and metadata.json()["resource"] == RESOURCE
        assert metadata.json()["authorization_servers"] == [ISSUER]
        assert "tools" not in metadata.json() and "capabilities" not in metadata.json()


def result_text(result: object) -> str:
    if hasattr(result, "model_dump"):
        return json.dumps(result.model_dump(mode="json", by_alias=True), ensure_ascii=False)
    return json.dumps(result, ensure_ascii=False)





READ_TOOLS = {"inspect_core", "inspect_core_assignment", "inspect_node", "inspect_subscription"}
DIAGNOSE_TOOLS = {"validate_saved_core", "check_node_readiness", "check_subscription_admission", "preview_subscription_rendering"}
STAGE_TOOLS = {"stage_blazecore_reload_grace", "stage_blazecore_assignment"}
PRIVATE_NOTE = "not-for-output-acceptance-note"
PRIVATE_NODE_LABEL = "not-for-output-node-label"


@dataclass(frozen=True)
class ManagedFixture:
    config_id: str
    revision: int
    node_uuid: str
    subscription_uuid: str
    source_digest: str

    @property
    def core_key(self) -> str:
        return f"blazecore:{self.config_id}"

    def scopes(self, action: str) -> tuple[str, ...]:
        return (
            CONNECT_SCOPE,
            f"waylane:{action}:core:{self.core_key}",
            f"waylane:{action}:node:{self.node_uuid}",
            f"waylane:{action}:subscription:{self.subscription_uuid}",
        )

    def assignment(self) -> dict:
        return {
            "config_id": self.config_id, "node_uuid": self.node_uuid, "expected_revision": self.revision,
            "expected_generation": 1, "expected_profile_revision": 0,
        }


async def seed_node(db, node: str) -> None:
    now = datetime.now(UTC)
    await db.execute(insert(node_agent_registrations).values(
        node_uuid=node, secret_hash="0" * 64, invitation_id=None, display_name=PRIVATE_NODE_LABEL,
        status="approved", agent_version="fixture-only", created_at=now, last_seen_at=now,
        capabilities=[*CAPABILITIES, BLAZE_DOCUMENT_CAPABILITY, BLAZE_SWAP_CAPABILITY, "xray.protobuf.binary"],
    ))
    await db.execute(insert(node_agent_blazecore_desired).values(
        node_uuid=node, generation=1, applied_generation=1, action="deploy", image=BLAZE_STABLE_IMAGE,
        config=blaze_pilot_config(BLAZE_STABLE_IMAGE), runtime_status="running", updated_at=now,
    ))


async def seed_fixture(sessions) -> ManagedFixture:
    node, subscription = str(uuid4()), uuid4()
    async with sessions() as db:
        core = await modern_draft(db, "scoped-management-fixture")
        source = listener()
        source["protocol"]["password"] = "synthetic-secret"
        await append_modern_entries(db, core["id"], core["revision"], [source])
        row = await repository.saved_row(db, core["id"])
        await seed_node(db, node)
        db.add(Subscription(uuid=subscription, note=PRIVATE_NOTE, entitlement="active"))
        await db.commit()
    assert row["revision"] > 1
    digest = sha256(row["encrypted_native_config"].encode()).hexdigest()
    return ManagedFixture(core["id"], row["revision"], node, str(subscription), digest)


def configured_app(issuer: FixtureIssuer, sessions) -> FastAPI:
    settings = ManagementMcpSettings(
        enabled=True, resource_url=RESOURCE, issuer_url=ISSUER, introspection_url=INTROSPECTION,
        introspection_client_id="fixture-rs", introspection_client_secret="fixture-not-a-production-secret",
        allowed_clients={"waylane-fixture-client"},
    )
    client = httpx.AsyncClient(transport=httpx.MockTransport(issuer.introspect), trust_env=False)
    app = FastAPI()
    app.include_router(admin.router)
    app.include_router(management_approvals.router)

    async def session():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = session
    install_management_mcp(
        app, settings, (*inspection_tools.inspection_tools(), *change_tools.change_tools(),
                        *render_diagnostic.render_tools()), introspection_client=client,
    )
    return app


async def exposed(session) -> set[str]:
    return {tool.name for tool in (await session.list_tools()).tools}


def check_redacted(result) -> None:
    serialized = result_text(result)
    assert all(value not in serialized for value in (PRIVATE_NOTE, PRIVATE_NODE_LABEL, "synthetic-secret", "vless://"))


async def result_data(session, name: str, **arguments) -> dict:
    result = await session.call_tool(name, arguments)
    check_redacted(result)
    assert not result.is_error, [item.text for item in result.content if item.type == "text"]
    assert isinstance(result.structured_content, dict)
    return result.structured_content


async def expected_denial(session, tool: str, code: str = "not_authorized", **arguments) -> None:
    result = await session.call_tool(tool, arguments)
    check_redacted(result)
    assert result.is_error and result.structured_content is None
    assert [item.text for item in result.content if item.type == "text"] == [code]


async def read_matrix(origin: str, issuer: FixtureIssuer, fixture: ManagedFixture) -> None:
    async with sdk(origin, issuer.issue("fixture-reader", fixture.scopes("read"))) as reader:
        assert await exposed(reader) == READ_TOOLS
        core = await result_data(reader, "inspect_core", core_key=fixture.core_key)
        assert core["core_key"] == fixture.core_key and core["revision"] == fixture.revision
        node = await result_data(reader, "inspect_node", node_uuid=fixture.node_uuid)
        assert node["node_uuid"] == fixture.node_uuid and node["status"] == "approved"
        subscription = await result_data(reader, "inspect_subscription", subscription_uuid=fixture.subscription_uuid)
        assert subscription == {"subscription_uuid": fixture.subscription_uuid, "status": "active"}
        assignment = await result_data(reader, "inspect_core_assignment", core_key=fixture.core_key,
                                       node_uuid=fixture.node_uuid)
        assert assignment == {
            "core_key": fixture.core_key, "node_uuid": fixture.node_uuid, "assigned": False,
            "recorded_applied": False, "mode": "persisted_state", "live_verified": False,
        }
        await expected_denial(reader, "inspect_core_assignment", core_key=fixture.core_key, node_uuid=str(uuid4()))
        await expected_denial(reader, "inspect_core", core_key=f"blazecore:{uuid4()}")
        await expected_denial(reader, "inspect_node", node_uuid=str(uuid4()))
        await expected_denial(reader, "inspect_subscription", subscription_uuid=str(uuid4()))
        await expected_denial(reader, "check_node_readiness", node_uuid=fixture.node_uuid)
        await expected_denial(reader, "stage_blazecore_assignment", **fixture.assignment())


    core_only = (CONNECT_SCOPE, f"waylane:read:core:{fixture.core_key}")
    async with sdk(origin, issuer.issue("fixture-core-reader", core_only)) as reader:
        assert await exposed(reader) == {"inspect_core"}
        await expected_denial(reader, "inspect_core_assignment", core_key=fixture.core_key, node_uuid=fixture.node_uuid)

async def diagnostics_matrix(origin: str, issuer: FixtureIssuer, fixture: ManagedFixture) -> None:
    async with sdk(origin, issuer.issue("fixture-diagnostician", fixture.scopes("diagnose"))) as diag:
        assert await exposed(diag) == DIAGNOSE_TOOLS
        core = await result_data(diag, "validate_saved_core", core_key=fixture.core_key, revision=fixture.revision)
        node = await result_data(diag, "check_node_readiness", node_uuid=fixture.node_uuid)
        subscription = await result_data(diag, "check_subscription_admission", subscription_uuid=fixture.subscription_uuid)
        assert core["outcome"] == "valid" and core["mode"] == "offline_schema"
        assert node["heartbeat_fresh"] and node["mode"] == "recorded_heartbeat"
        assert subscription["outcome"] == "local_gates_allow" and subscription["mode"] == "local_admission_only"
        assert all(result["live_verified"] is False for result in (core, node, subscription))
        await expected_denial(diag, "inspect_node", node_uuid=fixture.node_uuid)
        await expected_denial(diag, "check_subscription_admission", subscription_uuid=str(uuid4()))
        await render_matrix(diag, fixture)
    subscription_only = (CONNECT_SCOPE, f"waylane:diagnose:subscription:{fixture.subscription_uuid}")
    async with sdk(origin, issuer.issue("fixture-subscription-only", subscription_only)) as diag:
        assert await exposed(diag) == {"check_subscription_admission"}
        await expected_denial(diag, "preview_subscription_rendering", subscription_uuid=fixture.subscription_uuid,
                              node_uuid=fixture.node_uuid, format="xray")


async def render_matrix(diag, fixture: ManagedFixture) -> None:
    for target in ("xray", "sing_box"):
        args = {"subscription_uuid": fixture.subscription_uuid, "node_uuid": fixture.node_uuid, "format": target}
        summary = await result_data(diag, "preview_subscription_rendering", **args)
        assert summary == {
            "format": target, "media_type": "application/json", "rendering": "passed",
            "local_admission": "local_gates_allow", "node_status": "approved",
            "node_heartbeat_fresh": True, "node_advertises_xray": True,
            "mode": "synthetic_render_preview", "assignment_verified": False, "live_verified": False,
        }
        assert "192.0.2.1" not in result_text(summary) and str(render_diagnostic.FIXTURE_CREDENTIAL) not in result_text(summary)
        await expected_denial(diag, "preview_subscription_rendering", **(args | {"node_uuid": str(uuid4())}))


def check_review(review: dict, revision: int) -> None:
    assert review["state"] == "proposal_only" and review["expected_revision"] == revision
    assert not any(review[key] for key in ("applied", "persisted", "approval_granted"))
    assert len(review["review_fingerprint"]) == 64
    assert int(time()) < review["expires_at_unix"] <= int(time()) + 120


async def stage_matrix(origin: str, issuer: FixtureIssuer, fixture: ManagedFixture) -> None:
    core_only = (CONNECT_SCOPE, f"waylane:stage:core:{fixture.core_key}")
    async with sdk(origin, issuer.issue("fixture-core-reviewer", core_only)) as reviewer:
        assert await exposed(reviewer) == {"stage_blazecore_reload_grace"}
        await expected_denial(reviewer, "stage_blazecore_assignment", **fixture.assignment())
    async with sdk(origin, issuer.issue("fixture-change-reviewer", fixture.scopes("stage"))) as reviewer:
        assert await exposed(reviewer) == STAGE_TOOLS
        args = fixture.assignment()
        for _ in range(2):
            proposal = await result_data(reviewer, "stage_blazecore_assignment", **args)
            check_review(proposal, fixture.revision)
            assert proposal["node_preflight_required"] is True
        await expected_denial(reviewer, "stage_blazecore_assignment", code="stage_conflict",
                              **(args | {"expected_revision": fixture.revision - 1}))
        await expected_denial(reviewer, "stage_blazecore_assignment", **(args | {"node_uuid": str(uuid4())}))
        await expected_denial(reviewer, "apply_blazecore_assignment", **args)


async def unchanged(sessions, fixture: ManagedFixture, *, saved: bool = False) -> None:
    async with sessions() as db:
        config = await repository.saved_row(db, fixture.config_id)
        desired = node_agent_blazecore_desired.c
        node = (await db.execute(select(node_agent_blazecore_desired)
                                 .where(desired.node_uuid == fixture.node_uuid))).mappings().one()
        ciphertext = config["encrypted_native_config"]
        if saved:
            assert config["revision"] == fixture.revision + 1
            controls = editor_controls(read_modern_entries(ciphertext))
            assert controls["reload_grace"] == {"mode": "explicit", "seconds": 17}
        else:
            assert config["revision"] == fixture.revision
            assert sha256(ciphertext.encode()).hexdigest() == fixture.source_digest
        assert (node["generation"], node["applied_generation"], node["runtime_status"], node["action"]) == (
            1, 1, "running", "deploy",
        )
        assert node["config"] == blaze_pilot_config(BLAZE_STABLE_IMAGE)
        for table in (blazecore_apply_plans, node_agent_blazecore_profiles):
            assert await db.scalar(select(func.count()).select_from(table)) == 0
        subscription = await db.get(Subscription, UUID(fixture.subscription_uuid))
        assert subscription is not None and subscription.note == PRIVATE_NOTE and subscription.used_traffic == 0
        assert subscription.entitlement == "active" and subscription.status == "active"


APPROVALS = "/api/management-approvals"
CONFIRMATION = {"X-WayLane-Approval": "confirm"}


@dataclass(frozen=True)
class PanelActors:
    owner: str = field(repr=False)
    operator: str = field(repr=False)
    api_key: str = field(repr=False)


async def add_fixture_admin(db, name: str, password_hash: str, *, owner: bool) -> int:
    role = AdminRole(name=name, is_owner=owner)
    db.add(role)
    await db.flush()
    actor = Admin(username=name, hashed_password=password_hash, role_id=role.id)
    db.add(actor)
    await db.flush()
    return actor.id


async def seed_panel_actors(sessions) -> PanelActors:
    password_hash = await hash_password("scoped-panel-synthetic-" + token_urlsafe(12))
    async with sessions() as db:
        owner = await add_fixture_admin(db, "mcp-fixture-panel-owner", password_hash, owner=True)
        other = await add_fixture_admin(db, "mcp-fixture-panel-operator", password_hash, owner=False)
        db.add(JWT(secret_key=token_urlsafe(48)))
        api_key, _ = await insert_key_record(
            db, admin_id=owner, name="mcp-fixture-ordinary-api", note=None, inherit=True, permissions={}, expires=None,
        )
        await db.commit()
    return PanelActors(
        await create_admin_token(owner, "mcp-fixture-panel-owner", password_hash),
        await create_admin_token(other, "mcp-fixture-panel-operator", password_hash),
        api_key,
    )


def session_headers(origin: str, token: str, *, confirm: bool = True) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {token}", "Origin": origin, "Sec-Fetch-Site": "same-origin"}
    return headers | CONFIRMATION if confirm else headers


def approval_path(review: dict) -> str:
    return f"{APPROVALS}/{review['proposal_id']}/decision"


def decide_body(review: dict, decision: str = "approve") -> dict:
    return {"fingerprint": review["review_fingerprint"], "decision": decision}


async def make_reviews(origin: str, issuer: FixtureIssuer, fixture: ManagedFixture) -> tuple[str, tuple[dict, ...]]:
    agent = issuer.issue("fixture-proposer", fixture.scopes("stage"))
    async with sdk(origin, agent) as session:
        assert await exposed(session) == STAGE_TOOLS
        proposals = [
            await result_data(session, "stage_blazecore_reload_grace", config_id=fixture.config_id,
                              expected_revision=fixture.revision, seconds=seconds)
            for seconds in (17, 29, 43)
        ]
        repeated = await result_data(session, "stage_blazecore_reload_grace", config_id=fixture.config_id,
                                     expected_revision=fixture.revision, seconds=17)
        assert repeated["proposal_id"] == proposals[0]["proposal_id"]
        assert repeated["review_fingerprint"] == proposals[0]["review_fingerprint"]
    assert len({review["proposal_id"] for review in proposals}) == 3
    for proposal in proposals:
        check_pending_review(proposal, fixture.revision)
    return agent, tuple(proposals)


def check_pending_review(review: dict, revision: int) -> None:
    assert review["state"] == "pending" and review["expected_revision"] == revision
    assert review["persisted"] is True and not review["applied"] and not review["approval_granted"]
    assert str(UUID(review["proposal_id"])) == review["proposal_id"] and len(review["review_fingerprint"]) == 64
    assert int(time()) < review["expires_at_unix"] <= int(time()) + 120


async def panel_credential_matrix(client, origin: str, actors: PanelActors, mcp_token: str, review: dict) -> None:
    body, route = decide_body(review), approval_path(review)
    owner = session_headers(origin, actors.owner)
    same_origin = {"Origin": origin, "Sec-Fetch-Site": "same-origin"} | CONFIRMATION
    ordinary_key = {"X-Api-Key": actors.api_key} | same_origin
    assert (await client.get("/api/admin", headers=ordinary_key)).status_code == 200
    assert (await client.get(APPROVALS, headers=ordinary_key)).status_code == 401
    assert (await client.post(route, json=body, headers=same_origin)).status_code == 401
    assert (await client.post(route, json=body, headers=ordinary_key)).status_code == 401
    assert (await client.post(route, json=body, headers=session_headers(origin, mcp_token))).status_code == 401
    assert (await client.post(route, json=body, headers=session_headers(origin, actors.operator))).status_code == 403
    no_gesture = session_headers(origin, actors.owner, confirm=False)
    assert (await client.post(route, json=body, headers=no_gesture)).status_code == 403
    cross_site = owner | {"Origin": "https://different-origin.invalid", "Sec-Fetch-Site": "cross-site"}
    assert (await client.post(route, json=body, headers=cross_site)).status_code == 403
    wrong = body | {"fingerprint": "0" * 64}
    assert (await client.post(route, json=wrong, headers=owner)).status_code == 409
    detail = await client.get(f"{APPROVALS}/{review['proposal_id']}", headers=owner)
    assert detail.status_code == 200
    check_pending_review(detail.json(), review["expected_revision"])


async def consume_panel_reviews(client, origin: str, owner_token: str, proposals: tuple[dict, ...], revision: int) -> None:
    headers = session_headers(origin, owner_token)
    win, stale, decline = proposals
    decline_path = approval_path(decline)
    rejected = await client.post(decline_path, json=decide_body(decline, "decline"), headers=headers)
    assert rejected.status_code == 200 and rejected.json()["state"] == "declined"
    assert not rejected.json()["runtime_changed"]
    assert (await client.post(decline_path, json=decide_body(decline), headers=headers)).status_code == 409
    approvals = await asyncio.gather(*(
        client.post(approval_path(win), json=decide_body(win), headers=headers) for _ in range(2)
    ))
    assert sorted(response.status_code for response in approvals) == [200, 409]
    saved = next(response.json() for response in approvals if response.status_code == 200)
    assert saved["state"] == "applied" and saved["applied_revision"] == revision + 1 and not saved["runtime_changed"]
    outdated = await client.post(approval_path(stale), json=decide_body(stale), headers=headers)
    assert outdated.status_code == 200
    detail = await client.get(f"{APPROVALS}/{stale['proposal_id']}", headers=headers)
    assert detail.status_code == 200
    receipt = detail.json()
    assert receipt["state"] == "stale" and not receipt["applied"] and not receipt["runtime_changed"]

async def verify_panel_queue(client, origin: str, actors: PanelActors, proposals: tuple[dict, ...]) -> None:
    assert (await client.get(APPROVALS, headers=session_headers(origin, actors.operator))).status_code == 403
    response = await client.get(APPROVALS, headers=session_headers(origin, actors.owner))
    assert response.status_code == 200 and response.headers.get("cache-control", "").startswith("no-store")
    rows = response.json()["items"]
    assert {row["proposal_id"] for row in rows} == {row["proposal_id"] for row in proposals}
    assert all(row["state"] == "pending" and row["runtime_changed"] is False for row in rows)
    check_redacted(rows)


async def verify_durable_receipts(sessions, proposal_ids: set[str], revision: int) -> None:
    async with sessions() as db:
        rows = (await db.execute(select(management_mcp_proposals))).mappings().all()
    assert {row["proposal_id"] for row in rows} == proposal_ids
    assert sorted(row["state"] for row in rows) == ["applied", "declined", "stale"]
    assert [row["applied_revision"] for row in rows if row["state"] == "applied"] == [revision + 1]
    assert all(row["operator"] and row["decided_at"] for row in rows)


@pytest.mark.asyncio
async def test_scoped_mcp_official_sdk_on_local_managed_fixtures(tmp_path, monkeypatch, caplog):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'mcp.sqlite').as_posix()}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(inspection_tools, "GetDB", sessions)
    monkeypatch.setattr(change_tools, "GetDB", sessions)
    monkeypatch.setattr(render_diagnostic, "GetDB", sessions)
    monkeypatch.setattr(signing_key, "GetDB", sessions)
    await signing_key.get_secret_key.cache.clear()
    issuer = FixtureIssuer()
    expired = issuer.issue("fixture-expired", (CONNECT_SCOPE,), expires_delta=-5)
    wrong_audience = issuer.issue("fixture-other", (CONNECT_SCOPE,), audience="https://other.invalid/mcp")
    wrong_client = issuer.issue("fixture-unapproved", (CONNECT_SCOPE,), client_id="other-synthetic-client")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        fixture = await seed_fixture(sessions)
        actors = await seed_panel_actors(sessions)
        async with loopback(configured_app(issuer, sessions)) as origin:
            await check_pre_schema(origin, (None, expired, wrong_audience, wrong_client))
            await read_matrix(origin, issuer, fixture)
            await diagnostics_matrix(origin, issuer, fixture)
            with caplog.at_level(logging.INFO, logger="waylane.management_mcp"):
                await stage_matrix(origin, issuer, fixture)
                agent, reviews = await make_reviews(origin, issuer, fixture)
                await unchanged(sessions, fixture)
                async with httpx.AsyncClient(base_url=origin, trust_env=False, timeout=12) as client:
                    await verify_panel_queue(client, origin, actors, reviews)
                    await panel_credential_matrix(client, origin, actors, agent, reviews[0])
                    await consume_panel_reviews(client, origin, actors.owner, reviews, fixture.revision)
        await unchanged(sessions, fixture, saved=True)
        await verify_durable_receipts(sessions, {review["proposal_id"] for review in reviews}, fixture.revision)
        assert "approval=none outcome=proposal" in caplog.text
        assert "outcome=applied" in caplog.text and "outcome=declined" in caplog.text and "outcome=stale" in caplog.text
        protected = (actors.owner, actors.operator, actors.api_key, "synthetic-secret", *issuer.states)
        assert all(value not in caplog.text for value in protected)
    finally:
        await signing_key.get_secret_key.cache.clear()
        await engine.dispose()

def browser_app(issuer: FixtureIssuer, sessions, build: Path) -> FastAPI:
    app = configured_app(issuer, sessions)
    app.state.management_review_enabled = True
    app.include_router(management_approvals.capabilities)
    app.mount("/", StaticFiles(directory=build, html=True), name="fixture-panel")
    return app


async def run_receipt_browser(frontend: Path, origin: str, owner: str, proposal: dict) -> None:
    script = frontend / "tests" / "mcp-real-receipt.mjs"
    data = {"origin": origin, "token": owner, "proposal": proposal["proposal_id"],
            "revision": proposal["expected_revision"] + 1}
    runner = await asyncio.create_subprocess_exec(
        "node", str(script), cwd=frontend, stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
    )
    try:
        async with asyncio.timeout(50):
            output, _ = await runner.communicate(json.dumps(data).encode())
    finally:
        if runner.returncode is None:
            runner.kill()
            await runner.wait()
    logs = output.decode(errors="replace").replace(owner, "[fixture-token]")
    assert runner.returncode == 0, logs
    assert "PASS official SDK proposal" in logs


async def one_real_browser_proposal(origin: str, issuer: FixtureIssuer, fixture: ManagedFixture) -> dict:
    token = issuer.issue("fixture-browser-reviewer", (CONNECT_SCOPE, f"waylane:stage:core:{fixture.core_key}"))
    async with sdk(origin, token) as agent:
        assert await exposed(agent) == {"stage_blazecore_reload_grace"}
        proposal = await result_data(
            agent, "stage_blazecore_reload_grace", config_id=fixture.config_id,
            expected_revision=fixture.revision, seconds=17,
        )
    check_pending_review(proposal, fixture.revision)
    return proposal


async def check_browser_persistence(sessions, proposal: dict, revision: int) -> None:
    async with sessions() as db:
        row = (await db.execute(select(management_mcp_proposals))).mappings().one()
    assert row["proposal_id"] == proposal["proposal_id"]
    assert row["state"] == "applied" and row["applied_revision"] == revision + 1


@pytest.mark.skipif(os.environ.get("WAYLANE_MCP_BROWSER_ACCEPTANCE") != "1", reason="requires built frontend and Chromium")
@pytest.mark.asyncio
async def test_scoped_mcp_persisted_receipt_in_production_browser(tmp_path, monkeypatch):
    frontend = Path(__file__).resolve().parents[2] / "frontend"
    build = frontend / "build"
    assert (build / "index.html").is_file(), "Build the same checked-out frontend with VITE_BASE_API=/ first"
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'mcp-browser.sqlite').as_posix()}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(inspection_tools, "GetDB", sessions)
    monkeypatch.setattr(change_tools, "GetDB", sessions)
    monkeypatch.setattr(render_diagnostic, "GetDB", sessions)
    monkeypatch.setattr(signing_key, "GetDB", sessions)
    await signing_key.get_secret_key.cache.clear()
    issuer = FixtureIssuer()
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        fixture = await seed_fixture(sessions)
        actors = await seed_panel_actors(sessions)
        async with loopback(browser_app(issuer, sessions, build)) as origin:
            proposal = await one_real_browser_proposal(origin, issuer, fixture)
            await unchanged(sessions, fixture)
            await run_receipt_browser(frontend, origin, actors.owner, proposal)
        await unchanged(sessions, fixture, saved=True)
        await check_browser_persistence(sessions, proposal, fixture.revision)
    finally:
        await signing_key.get_secret_key.cache.clear()
        await engine.dispose()
