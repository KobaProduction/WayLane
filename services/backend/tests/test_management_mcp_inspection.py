"""Use only synthetic resources; prove exact ACLs and redacted offline checks."""

from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from unittest.mock import create_autospec
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy import insert, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core_configs_catalog.adapters.document import encode_source
from app.db.base import Base
from app.db.editor_history import remember
from app.db.models import (
    CoreConfig,
    Subscription,
    blazecore_saved_configs,
    node_agent_registrations,
    node_agent_xray_desired,
)
from app.management_mcp.adapters.inspection import SqlInspection
from app.management_mcp.adapters.inspection_tools import CoreInput, NodeInput, SubscriptionInput, ValidateCoreInput
from app.management_mcp.application.inspection import Inspection
from app.management_mcp.domain.access import AccessDenied, Principal
from app.management_mcp.domain.inspection import CoreTarget, ResourceUnavailable
from app.management_mcp.ports.inspection import InspectionStore

_NOW = datetime(2026, 12, 17, tzinfo=UTC)
_FIRST = UUID("833d8bbe-809a-4bd0-8ca0-e6eac9d3ecd2")
_OTHER = UUID("80b21f95-a8bf-4c63-ab3d-814089ae9d4c")
_SECRET = "test-secret-must-never-be-returned"


def _principal(*grants: str) -> Principal:
    return Principal("https://issuer.example.test", "qa-operator", "qa-client", frozenset(grants))


@pytest.mark.asyncio
@pytest.mark.parametrize(("resource", "method", "source", "action", "extra"), [
    ("core", "inspect_core", "core", "read", ()),
    ("core", "validate_core", "validate", "diagnose", (1,)),
    ("node", "inspect_node", "node", "read", ()),
    ("node", "check_node", "readiness", "diagnose", ()),
    ("subscription", "inspect_subscription", "subscription", "read", ()),
    ("subscription", "check_subscription", "admission", "diagnose", ()),
])
async def test_exact_grants_are_enforced_before_each_store_call(resource, method, source, action, extra):
    store = create_autospec(InspectionStore, instance=True)
    arg = CoreTarget.from_key("xray:5") if resource == "core" else _FIRST
    key = arg.key if isinstance(arg, CoreTarget) else str(arg)
    other = "xray:6" if resource == "core" else str(_OTHER)
    call = getattr(Inspection(store), method)
    reader = getattr(store, source)
    opposite = "read" if action == "diagnose" else "diagnose"
    denied = (
        _principal(f"waylane:{action}:{resource}:{other}"),
        _principal(f"waylane:{opposite}:{resource}:{key}"),
        _principal(f"waylane:{action}:{resource}:*"),
    )
    for principal in denied:
        with pytest.raises(AccessDenied):
            await call(principal, arg, *extra)
    reader.assert_not_awaited()

    reader.return_value = None
    with pytest.raises(ResourceUnavailable):
        await call(_principal(f"waylane:{action}:{resource}:{key}"), arg, *extra)
    reader.assert_awaited_once_with(arg, *extra)


@pytest.mark.parametrize(("model", "payload"), [
    (CoreInput, {"core_key": "xray:01"}),
    (CoreInput, {"core_key": "xray:9223372036854775808"}),
    (CoreInput, {"core_key": "blazecore:new"}),
    (CoreInput, {"core_key": "https://example.test/"}),
    (NodeInput, {"node_uuid": str(_FIRST).upper()}),
    (NodeInput, {"node_uuid": str(_FIRST), "endpoint": "https://example.test/"}),
    (SubscriptionInput, {"subscription_uuid": f"{_FIRST}.token"}),
    (ValidateCoreInput, {"core_key": "xray:1", "revision": "1"}),
    (ValidateCoreInput, {"core_key": "xray:1", "revision": True}),
    (ValidateCoreInput, {"core_key": "xray:1", "revision": 0}),
])
def test_input_has_no_addresses_tokens_or_noncanonical_scope_aliases(model, payload):
    with pytest.raises(ValidationError):
        model.model_validate(payload)


@pytest_asyncio.fixture
async def session(monkeypatch, tmp_path):
    monkeypatch.setenv("WAYLANE_TLS_SECRET_KEY", Fernet.generate_key().decode())
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'inspection.db'}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            yield db
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_core_revision_and_offline_validation_never_return_name_or_credentials(session):
    valid = CoreConfig(name=_SECRET, config={"inbounds": [], "outbounds": [], "privateKey": _SECRET})
    invalid = CoreConfig(name=_SECRET, config={"inbounds": [{"protocol": "http"}], "outbounds": []})
    session.add_all((valid, invalid))
    await session.flush()
    await remember(session, valid.id, 1, {"name": _SECRET, "config": valid.config})
    valid.revision = 2
    blaze = str(uuid4())
    await session.execute(insert(blazecore_saved_configs).values(
        id=blaze, name=_SECRET, revision=1, encrypted_native_config=encode_source([]),
        native_summary={"fake": _SECRET}, created_at=_NOW, updated_at=_NOW,
    ))
    await session.commit()

    store = SqlInspection(session)
    xray = CoreTarget.from_key(f"xray:{valid.id}")
    view = await store.core(xray)
    assert view.revision == 2 and [row.revision for row in view.archived_revisions] == [1]
    stale = await store.validate(xray, 1)
    assert stale.outcome == "stale" and stale.current_revision == 2
    good = await store.validate(xray, 2)
    assert good.outcome == "valid" and good.mode == "offline_schema" and good.live_verified is False
    bad = await store.validate(CoreTarget.from_key(f"xray:{invalid.id}"), 1)
    assert bad.outcome == "invalid"
    blaze_result = await store.validate(CoreTarget.from_key(f"blazecore:{blaze}"), 1)
    assert blaze_result.outcome == "valid"
    assert _SECRET not in repr((view, stale, good, bad, blaze_result))


@pytest.mark.asyncio
async def test_node_diagnostic_only_uses_approved_and_current_recorded_heartbeat(session):
    await session.execute(insert(node_agent_registrations).values(
        node_uuid=str(_FIRST), display_name=_SECRET, secret_hash=_SECRET, status="approved",
        capabilities=["xray.protobuf.binary", _SECRET], agent_version=_SECRET,
        observed_ip="192.0.2.10", last_seen_at=_NOW, created_at=_NOW,
    ))
    await session.commit()
    current = await SqlInspection(session, lambda: _NOW + timedelta(seconds=90)).readiness(_FIRST)
    assert current.heartbeat_fresh and current.snapshot.supports_xray and current.live_verified is False
    assert _SECRET not in repr(asdict(current)) and "192.0.2.10" not in repr(asdict(current))
    for clock in (_NOW + timedelta(seconds=91), _NOW - timedelta(seconds=1)):
        result = await SqlInspection(session, lambda moment=clock: moment).readiness(_FIRST)
        assert not result.heartbeat_fresh
    assert await SqlInspection(session).readiness(_OTHER) is None


@pytest.mark.asyncio
async def test_subscription_checks_local_gates_and_precedence_without_leaking_credentials(session):
    subject = Subscription(entitlement="payment_required", entitlement_revision=1,
                           proxy_settings={"password": _SECRET}, note=_SECRET)
    subject.data_limit = 10
    subject.used_traffic = 10
    session.add(subject)
    await session.commit()
    store = SqlInspection(session)
    limit = await store.admission(subject.uuid)
    assert limit.outcome == "traffic_limit"
    subject.used_traffic -= 1
    await session.commit()
    pay = await store.admission(subject.uuid)
    assert pay.outcome == "payment_required"
    subject.entitlement = "active"
    await session.commit()
    allowed = await store.admission(subject.uuid)
    assert allowed.outcome == "local_gates_allow" and allowed.live_verified is False
    meta = await store.subscription(subject.uuid)
    assert _SECRET not in repr((limit, pay, allowed, meta))
    assert await store.admission(_OTHER) is None


@pytest.mark.asyncio
async def test_assignment_requires_both_exact_read_grants_before_storage():
    target = CoreTarget.from_key("xray:5")
    store = create_autospec(InspectionStore, instance=True)
    service = Inspection(store)
    core = "waylane:read:core:xray:5"
    node = f"waylane:read:node:{_FIRST}"
    for scopes in ((core,), (node,), (core, f"waylane:read:node:{_OTHER}"), (node, "waylane:read:core:xray:6")):
        with pytest.raises(AccessDenied):
            await service.inspect_assignment(_principal(*scopes), target, _FIRST)
    store.assignment.assert_not_awaited()
    await service.inspect_assignment(_principal(core, node), target, _FIRST)
    store.assignment.assert_awaited_once_with(target, _FIRST)


@pytest.mark.asyncio
async def test_assignment_is_exact_pair_and_reports_recorded_status_only(session):
    first = CoreConfig(name="Local core", config={"inbounds": [], "outbounds": []})
    second = CoreConfig(name="Another core", config={"inbounds": [], "outbounds": []})
    session.add_all((first, second))
    await session.flush()
    await session.execute(insert(node_agent_registrations).values(
        node_uuid=str(_FIRST), display_name=_SECRET, secret_hash=_SECRET, status="approved",
        capabilities=["xray.protobuf.binary"], agent_version=_SECRET, created_at=_NOW,
    ))
    await session.execute(insert(node_agent_xray_desired).values(
        node_uuid=str(_FIRST), source_core_id=first.id, generation=2, applied_generation=1, action="deploy",
        runtime_status="running", image_version=_SECRET, config={"secret": _SECRET}, updated_at=_NOW,
    ))
    await session.commit()
    store = SqlInspection(session)
    target = CoreTarget.from_key(f"xray:{first.id}")
    recorded = await store.assignment(target, _FIRST)
    assert recorded.assigned and not recorded.recorded_applied and not recorded.live_verified
    assert recorded.mode == "persisted_state" and _SECRET not in repr(recorded)
    assert not (await store.assignment(target, _OTHER)).assigned
    assert not (await store.assignment(CoreTarget.from_key(f"xray:{second.id}"), _FIRST)).assigned

    await session.execute(update(node_agent_xray_desired).values(applied_generation=2))
    await session.commit()
    applied = await store.assignment(target, _FIRST)
    assert applied.assigned and applied.recorded_applied and not applied.live_verified
