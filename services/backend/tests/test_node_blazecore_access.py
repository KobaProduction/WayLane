"""Isolated entitlement -> binary WSS -> managed BlazeCore lease contract."""

import asyncio
import hashlib
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import HTTPException
from google.protobuf.json_format import MessageToDict
from pydantic import ValidationError
from sqlalchemy import create_engine, insert, inspect, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.blazecore_control.domain.release import (
    BLAZE_CAPABILITY,
    BLAZE_CORE_ID,
    BLAZE_MANAGEMENT_CAPABILITY,
    BLAZE_STABLE_IMAGE,
    blaze_pilot_config,
)
from app.blazecore_usage.adapters import (
    BLAZE_ACCESS_CAPABILITY,
    LEASE_SECONDS,
    BlazeAccessReport,
    build_blaze_grants,
    record_blaze_report,
    remember_issued_grants,
)
from app.db.base import Base
from app.db.crud.settings import write_blazecore_traffic_accounting
from app.db.models import (
    Group,
    Settings,
    Subscription,
    SubscriptionStatus,
    node_agent_blazecore_desired,
    node_agent_blazecore_groups,
    node_agent_blazecore_profiles,
    node_agent_blazecore_usage,
    node_agent_blazecore_usage_hours,
    node_agent_registrations,
    subscriptions_groups_association,
)
from app.db.subscription_reconcile import subscription_reconcile_state
from app.models.blazecore_release import BlazeDesiredInput
from app.models.settings import TrafficAccountingSettings
from app.node_binary_transport import adapters as control
from app.routers.node_registry import (
    BlazeGroupInput,
    get_blazecore_access,
    get_blazecore_usage,
    set_blazecore_access,
    set_desired_blazecore,
)

CAPS = [BLAZE_CAPABILITY, BLAZE_MANAGEMENT_CAPABILITY, BLAZE_ACCESS_CAPABILITY]


def sample(subject, expiry=None, up="0", down="0"):
    return {"subscription_uuid": str(subject), "expires_at": expiry,
            "active_sessions": 0, "uplink": up, "downlink": down}


def access_payload(epoch, revision="0", subjects=None):
    return {"epoch": str(epoch), "revision": revision, "runtime_generation": "1",
            "subjects": [] if subjects is None else subjects}


@pytest.mark.asyncio
async def test_scope_revocation_retries_until_ack_even_if_last_count_was_zero():
    session = control.AgentBinarySession(str(uuid4()), "synthetic")
    data = access_payload(uuid4())
    data["scopes"] = {"private": {"active": 0, "revision": "1"}}
    stale = BlazeAccessReport.model_validate(data)
    grant = {"subscription_uuid": str(uuid4()), "credential_uuid": str(uuid4()), "expires_at": "190"}
    await session._send_scope(1, stale, "private", [grant], "2")
    first = session.outgoing.get_nowait()
    assert MessageToDict(first.payload)["grants"] == [grant]

    await session._send_scope(1, stale, "private", [], "2")
    withdrawal = session.outgoing.get_nowait()
    assert withdrawal.operation == "replace"
    assert MessageToDict(withdrawal.payload)["grants"] == []
    previous = session._scope_attempts["private"]
    session._scope_attempts["private"] = replace(previous, sent_at=previous.sent_at - 6)
    await session._send_scope(1, stale, "private", [], "2")
    retry = MessageToDict(session.outgoing.get_nowait().payload)
    assert retry["grants"] == [] and retry["sync_id"] != previous.sync_id

    data["scopes"]["private"].update(revision="2", applied_sync_id=retry["sync_id"])
    applied = BlazeAccessReport.model_validate(data)
    sent = session._scope_attempts["private"]
    session._scope_attempts["private"] = replace(sent, sent_at=sent.sent_at - 31)
    await session._send_scope(1, applied, "private", [], "2")
    assert session.outgoing.empty()


@pytest.mark.asyncio
async def test_scoped_accounting_accepted_lease_only(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'scoped.db'}")
    node, subject, epoch = str(uuid4()), uuid4(), uuid4()
    now = datetime.now(UTC)
    expiry = str(int(now.timestamp()) + 90)
    grant = {"subscription_uuid": str(subject), "credential_uuid": str(uuid4()), "expires_at": expiry}
    session = control.AgentBinarySession(node, "synthetic")
    session._session_capabilities = {*CAPS, control.BLAZE_PROFILE_CAPABILITY, control.TAGGED_CAPABILITY, control.SCOPED_USAGE}
    payload = access_payload(epoch)
    payload["scopes"] = {tag: {"active": 1, "revision": "1"} for tag in ("red", "blue")}

    async def projection(*args):
        return {"red": [grant], "blue": [grant]}

    monkeypatch.setattr(control, "scoped_grants", projection)
    for tag, scope in payload["scopes"].items():
        await session._send_scope(1, BlazeAccessReport.model_validate(payload), tag, [grant], "2")
        scope.update(revision="2", applied_sync_id=session._scope_attempts[tag].sync_id)

    async def observe(up, down):
        for scope in payload["scopes"].values():
            scope["usage"] = [[str(subject), str(up), str(down), expiry]]
        report = BlazeAccessReport.model_validate(payload)
        session._require_report_capabilities(report)
        assert await record_blaze_report(db, node, 1, report, verify_scopes=session._verified_scopes)
        return await db.scalar(select(Subscription.used_traffic))

    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            db.add_all([Subscription(uuid=subject, entitlement="active", proxy_settings={}),
                        Settings(webhook={}, notification_enable={}, subscription={}, hwid={}, general={})])
            await db.execute(insert(node_agent_registrations).values(
                node_uuid=node, secret_hash="fixture", display_name="fixture", status="approved",
                agent_version="fixture", capabilities=CAPS, created_at=now,
            ))
            await db.execute(insert(node_agent_blazecore_desired).values(
                node_uuid=node, generation=1, applied_generation=1, action="deploy", runtime_status="running",
                image=BLAZE_STABLE_IMAGE, config=blaze_pilot_config(BLAZE_STABLE_IMAGE), updated_at=now,
            ))
            await db.execute(insert(node_agent_blazecore_profiles).values(
                node_uuid=node, generation=1, status="applied", revision=2, applied_revision=2,
                epoch=str(epoch), native_generation="1", ports={}, updated_at=now,
            ))
            await db.commit()
            assert await observe(100, 200) == 0
            assert await observe(110, 230) == 80
            assert await observe(110, 230) == 80
            assert await observe(95, 220) == 80
            payload["scopes"]["red"]["applied_sync_id"] = str(uuid4())
            assert await observe(120, 240) == 100
            row = (await db.execute(select(node_agent_blazecore_usage_hours))).one()
            assert (row.uplink, row.downlink) == (30, 70)
            assert await db.scalar(select(Subscription.online_at)) is not None
            await write_blazecore_traffic_accounting(db, TrafficAccountingSettings(enabled=False))
            assert await observe(130, 270) == 100
            await write_blazecore_traffic_accounting(db, TrafficAccountingSettings(enabled=True))
            assert await observe(150, 280) == 100
    finally:
        await engine.dispose()


def test_blaze_access_exact_wire_numbers():
    epoch, subject = uuid4(), uuid4()
    valid = access_payload(epoch, "18446744073709551615", [
        sample(subject, up="18446744073709551615", down="9007199254740993"),
    ])
    report = BlazeAccessReport.model_validate(valid)
    assert report.subjects[0].uplink == "18446744073709551615"
    for invalid in (
        {**valid, "revision": 1},
        {**valid, "revision": "18446744073709551616"},
        {**valid, "runtime_generation": "0"},
        {**valid, "subjects": [sample(subject, up="01")]},
        {**valid, "subjects": [sample(subject, down=9007199254740993)]},
        {**valid, "subjects": [sample(subject), sample(subject)]},
        {**valid, "subjects": [{**sample(subject), "active_sessions": True}]},
        {**valid, "subjects": [{**sample(subject), "active_sessions": 1.5}]},
    ):
        with pytest.raises(ValidationError):
            BlazeAccessReport.model_validate(invalid)


def test_blaze_group_lease_reconcile_and_epoch_usage(tmp_path, monkeypatch):
    async def exercise():
        node_uuid = uuid4()
        node = str(node_uuid)
        secret = f"wl_node_{node}_synthetic_only"
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/blaze-access.db")
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        monkeypatch.setattr(control, "SessionLocal", sessions)

        def subscriber(entitlement="active", **fields):
            return Subscription(entitlement=entitlement, status=SubscriptionStatus.active,
                                proxy_settings={"vless": {"id": str(uuid4())}}, **fields)

        async def receive_report(session, epoch, revision="0", subjects=None, generation=1):
            await session.receive(control.new_message(
                "blazecore_access", node, core_id=BLAZE_CORE_ID, generation=generation,
                payload=access_payload(epoch, revision, subjects)))

        async def next_sync(session):
            await session.push_desired()
            msg = session.outgoing.get_nowait()
            assert msg.kind == "blazecore_sync" and msg.core_id == BLAZE_CORE_ID
            assert msg.operation == "replace" and msg.generation == 1
            return MessageToDict(msg.payload, preserving_proto_field_name=True)

        try:
            async with sessions() as db:
                group = Group(name="Blaze pilot", inbounds=[])
                other = Group(name="Other", inbounds=[])
                paid, short, unpaid, suspended, exhausted, expired, outsider = (
                    subscriber(), subscriber(), subscriber("payment_required", entitlement_revision=1),
                    subscriber("suspended"), subscriber(used_traffic=50, data_limit=50),
                    subscriber(), subscriber(),
                )
                db.add_all([group, other, paid, short, unpaid, suspended, exhausted, expired, outsider])
                await db.flush()
                now = datetime.now(UTC)
                short_end = now + timedelta(seconds=70)
                await db.execute(update(Subscription).where(Subscription.uuid == short.uuid).values(
                    _expire=short_end))
                await db.execute(update(Subscription).where(Subscription.uuid == expired.uuid).values(
                    _expire=now - timedelta(seconds=1)))
                for subject in (paid, short, unpaid, suspended, exhausted, expired):
                    await db.execute(insert(subscriptions_groups_association).values(
                        subscription_uuid=subject.uuid, groups_id=group.id))
                await db.execute(insert(subscriptions_groups_association).values(
                    subscription_uuid=outsider.uuid, groups_id=other.id))
                await db.execute(insert(node_agent_registrations).values(
                    node_uuid=node, secret_hash=hashlib.sha256(secret.encode()).hexdigest(),
                    invitation_id=None, display_name="blaze-access-qa", agent_version="0.1.0",
                    status="approved", capabilities=CAPS, created_at=now))
                group_id = group.id
                paid_uuid, short_uuid, outsider_uuid = paid.uuid, short.uuid, outsider.uuid
                paid_key = paid.proxy_settings["vless"]["id"]
                await db.commit()
                await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                    action="deploy", expected_generation=0, image=BLAZE_STABLE_IMAGE), db=db, _=object())
                with pytest.raises(HTTPException):
                    await set_blazecore_access(node_uuid, BlazeGroupInput(
                        expected_generation=1, group_id=group_id), db=db, _=object())
                await db.rollback()

            session = control.AgentBinarySession(node, secret)
            await session.receive(control.new_message("hello", node))
            ack = session.outgoing.get_nowait()
            assert ack.kind == "hello_ack"
            assert BLAZE_ACCESS_CAPABILITY in MessageToDict(ack.payload)["server_capabilities"]
            epoch = uuid4()
            with pytest.raises(ValueError):
                await receive_report(session, epoch)
            await session.receive(control.new_message("telemetry", node, payload={
                "node_version": "0.1.0", "capabilities": CAPS,
            }))
            await session.push_desired()
            assert session.outgoing.get_nowait().kind == "desired"
            await session.receive(control.new_message(
                "result", node, core_id=BLAZE_CORE_ID, generation=1, status="running"))
            assert session.outgoing.get_nowait().status == "accepted"
            await receive_report(session, epoch)
            await session.push_desired()
            assert session.outgoing.empty(), "enrollment/deploy must not create grants"

            async with sessions() as db:
                with pytest.raises(HTTPException):
                    await set_blazecore_access(node_uuid, BlazeGroupInput(
                        expected_generation=2, group_id=group_id), db=db, _=object())
                await db.rollback()
                visible = await set_blazecore_access(node_uuid, BlazeGroupInput(
                    expected_generation=1, group_id=group_id), db=db, _=object())
                assert visible["group_id"] == group_id and visible["billing"] is False
            sync = await next_sync(session)
            assert sync["epoch"] == str(epoch) and sync["revision"] == "0"
            grants = {g["subscription_uuid"]: g for g in sync["grants"]}
            assert set(grants) == {str(paid_uuid), str(short_uuid)}
            assert grants[str(paid_uuid)]["credential_uuid"] == paid_key
            assert int(grants[str(paid_uuid)]["expires_at"]) <= int(datetime.now(UTC).timestamp()) + LEASE_SECONDS
            assert int(grants[str(short_uuid)]["expires_at"]) == int(short_end.timestamp())

            paid_expiry = grants[str(paid_uuid)]["expires_at"]
            short_expiry = grants[str(short_uuid)]["expires_at"]
            records = [
                sample(paid_uuid, paid_expiry, "18446744073709551615", "9007199254740993"),
                sample(short_uuid, short_expiry, "17", "22"),
                sample(outsider_uuid, None, "999", "999"),
            ]
            await receive_report(session, epoch, "1", records)
            await session.push_desired()
            assert session.outgoing.empty(), "confirmed unchanged leases must not churn revisions"
            async with sessions() as db:
                visible = await get_blazecore_usage(node_uuid, db=db, _=object())
                assert visible["billing"] is False and len(visible["items"]) == 2
                by_subject = {r["subscription_uuid"]: r for r in visible["items"]}
                assert by_subject[paid_uuid]["uplink"] == "18446744073709551615"
                assert by_subject[paid_uuid]["downlink"] == "9007199254740993"
                assert (await db.get(Subscription, paid_uuid)).used_traffic == 0

            # Stale runtime reports cannot extend a lease, even when renewal is due.
            session._blaze_sync = replace(session._blaze_sync, sent_at=session._blaze_sync.sent_at - 31)
            generation, snapshot, observed = session._blaze_report
            session._blaze_report = (generation, snapshot, observed - 36)
            await session.push_desired()
            assert session.outgoing.empty()
            await receive_report(session, epoch, "1", records)

            async def unavailable(*args, **kwargs):
                raise SQLAlchemyError("synthetic optional diagnostic failure")

            # A failure in the optional BlazeCore read does not close the
            # binary control session or permit lease extension.
            with monkeypatch.context() as scoped:
                scoped.setattr(control, "build_blaze_grants", unavailable)
                await session.push_desired()
                assert session.outgoing.empty() and session._blaze_report is None
                await session.receive(control.new_message("ping", node))
                assert session.outgoing.get_nowait().kind == "pong"
            await receive_report(session, epoch, "1", records)
            renewed = await next_sync(session)
            assert renewed["revision"] == "1"
            assert {g["subscription_uuid"] for g in renewed["grants"]} == set(grants)
            await receive_report(session, epoch, "2", records)

            async with sessions() as db:
                await db.execute(update(Subscription).where(
                    Subscription.uuid == paid_uuid).values(entitlement="suspended"))
                await db.commit()
            revoke = await next_sync(session)
            assert revoke["revision"] == "2"
            assert [g["subscription_uuid"] for g in revoke["grants"]] == [str(short_uuid)]
            # A retransmitted old sample cannot roll a cursor backwards.
            await receive_report(session, epoch, "1", [sample(paid_uuid, None, "1", "1")])
            await receive_report(session, epoch, "3", [
                sample(paid_uuid, None, "18446744073709551615", "9007199254740993"),
                sample(short_uuid, short_expiry, "19", "24"),
            ])
            await receive_report(session, epoch, "3", [sample(short_uuid, short_expiry, "18", "23")])

            # A new runtime epoch gets only the currently entitled subject.
            new_epoch = uuid4()
            await receive_report(session, new_epoch)
            new_sync = await next_sync(session)
            assert new_sync["epoch"] == str(new_epoch) and new_sync["revision"] == "0"
            assert [g["subscription_uuid"] for g in new_sync["grants"]] == [str(short_uuid)]
            # Old-epoch reports cannot cause old leases to be renewed.
            await receive_report(session, epoch, "4", records)
            await receive_report(session, new_epoch, "1", [
                sample(short_uuid, new_sync["grants"][0]["expires_at"], "3", "4"),
            ])
            async with sessions() as db:
                rows = (await db.execute(select(node_agent_blazecore_usage))).mappings().all()
                assert len(rows) == 3
                usage = {(r["epoch"], r["subscription_uuid"]): r for r in rows}
                assert usage[(str(epoch), short_uuid)]["uplink"] == "19"
                assert usage[(str(new_epoch), short_uuid)]["uplink"] == "3"
                assert usage[(str(epoch), paid_uuid)]["uplink"] == "18446744073709551615"
                assert (await db.get(Subscription, short_uuid)).used_traffic == 0
                await db.execute(update(Group).where(Group.id == group_id).values(is_disabled=True))
                await db.commit()
            disabled = await next_sync(session)
            assert disabled["grants"] == []
            await receive_report(session, new_epoch, "2", [sample(short_uuid, None, "3", "4")])
            async with sessions() as db:
                await db.execute(update(Group).where(Group.id == group_id).values(is_disabled=False))
                await db.commit()
            restored = await next_sync(session)
            assert [g["subscription_uuid"] for g in restored["grants"]] == [str(short_uuid)]
            await receive_report(session, new_epoch, "3", [
                sample(short_uuid, restored["grants"][0]["expires_at"], "3", "4"),
            ])
            async with sessions() as db:
                await set_blazecore_access(node_uuid, BlazeGroupInput(
                    expected_generation=1, group_id=None), db=db, _=object())
            empty = await next_sync(session)
            assert empty["epoch"] == str(new_epoch) and empty["grants"] == []
            await receive_report(session, new_epoch, "4", [sample(short_uuid, None, "3", "4")])
            await session.push_desired()
            assert session.outgoing.empty()

            async with sessions() as db:
                assert (await get_blazecore_access(node_uuid, db=db, _=object()))["group_id"] is None
                await set_blazecore_access(node_uuid, BlazeGroupInput(
                    expected_generation=1, group_id=group_id), db=db, _=object())
                await set_desired_blazecore(node_uuid, BlazeDesiredInput(
                    action="stop", expected_generation=1), db=db, _=object())
                assert (await db.execute(select(node_agent_blazecore_groups))).first() is None
            await session.push_desired()
            stop = session.outgoing.get_nowait()
            assert stop.kind == "desired" and stop.operation == "stop" and stop.generation == 2
            assert session.outgoing.empty()
        finally:
            await engine.dispose()

    asyncio.run(exercise())

@pytest.mark.asyncio
async def test_blaze_verified_quota_crossing_commits_the_same_durable_intent(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'blaze-billing.db').as_posix()}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    node = str(uuid4())
    subject, epoch, sync = uuid4(), uuid4(), uuid4()
    now = datetime.now(UTC)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            group = Group(name="Blaze accounting fixture", inbounds=[])
            db.add_all([
                group,
                Settings(webhook={}, notification_enable={}, subscription={}, hwid={}, general={}),
                Subscription(uuid=subject, entitlement="active", data_limit=100,
                             proxy_settings={"vless": {"id": str(uuid4())}}),
            ])
            await db.flush()
            await db.execute(insert(subscriptions_groups_association).values(subscription_uuid=subject, groups_id=group.id))
            await db.execute(insert(node_agent_registrations).values(
                node_uuid=node, secret_hash="fixture-only", display_name="fixture", status="approved",
                agent_version="fixture", capabilities=CAPS, created_at=now,
            ))
            await db.execute(insert(node_agent_blazecore_desired).values(
                node_uuid=node, generation=1, applied_generation=1, action="deploy", runtime_status="running",
                image=BLAZE_STABLE_IMAGE, config=blaze_pilot_config(BLAZE_STABLE_IMAGE), updated_at=now,
            ))
            await db.execute(insert(node_agent_blazecore_groups).values(node_uuid=node, group_id=group.id, generation=1))
            await db.execute(insert(node_agent_blazecore_profiles).values(
                node_uuid=node, generation=1, status="applied", revision=2, applied_revision=2,
                epoch=str(epoch), native_generation="1", ports={"vless": 8443}, updated_at=now,
            ))
            grants = await build_blaze_grants(db, node, 1, now, protocols={"vless"})
            assert len(grants) == 1
            assert await remember_issued_grants(
                db, node, 1, epoch, grants, now, access_revision="0", profile_revision="2", sync_id=str(sync),
            )
            expiry = grants[0]["expires_at"]
            await db.commit()
            await write_blazecore_traffic_accounting(db, TrafficAccountingSettings(enabled=True))

        def report(up, down):
            payload = access_payload(epoch, "1", [sample(subject, expiry, str(up), str(down))])
            return BlazeAccessReport.model_validate({**payload, "applied_sync_id": str(sync)})

        async with sessions() as db:
            assert await record_blaze_report(db, node, 1, report(10, 10))
            assert await record_blaze_report(db, node, 1, report(40, 35))
            watermark = select(subscription_reconcile_state.c.requested_revision)
            assert await db.scalar(watermark) is None
            assert await db.scalar(select(Subscription.used_traffic).where(Subscription.uuid == subject)) == 55
            assert await record_blaze_report(db, node, 1, report(95, 55))
            assert await record_blaze_report(db, node, 1, report(95, 55))
            assert await db.scalar(watermark) == 1
            assert await db.scalar(select(Subscription.used_traffic).where(Subscription.uuid == subject)) == 130
            assert not await build_blaze_grants(db, node, 1, now, protocols={"vless"})
    finally:
        await engine.dispose()


def test_blaze_access_migration_is_additive(tmp_path):
    import importlib.util
    from pathlib import Path

    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = (Path(__file__).resolve().parents[1] / "app/db/migrations/versions"
            / "7b2e9c04a613_blazecore_access_usage.py")
    spec = importlib.util.spec_from_file_location("blaze_access_migration", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    engine = create_engine(f"sqlite:///{tmp_path}/migration.db")
    try:
        with engine.begin() as conn:
            conn.exec_driver_sql("CREATE TABLE node_agent_registrations (node_uuid VARCHAR(36) PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE groups (id INTEGER PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE preserved_xray (generation INTEGER)")
            module.op = Operations(MigrationContext.configure(conn))
            module.upgrade()
            for model in (node_agent_blazecore_groups, node_agent_blazecore_usage):
                expected = {c.name for c in model.columns}
                if model is node_agent_blazecore_usage:
                    expected -= {"lease_expires_at", "issued_expiry", "issued_revision",
                                 "issued_profile_revision", "confirmed_profile_revision", "issued_sync_id",
                                 "issued_credential_digest", "confirmed_credential_digest",
                                 "lease_observed_at", "billing_ready"}
                assert {c["name"] for c in inspect(conn).get_columns(model.name)} == expected
            module.downgrade()
            assert set(inspect(conn).get_table_names()) == {
                "node_agent_registrations", "groups", "preserved_xray"}
    finally:
        engine.dispose()
