"""Offline characterization of public Xray balancers and standalone fallback."""

import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import event
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base
from app.db.host_balancer import host_balancers
from app.db.models import SubscriptionStatus
from app.host_rendering.adapters.projection import project_subscription_inbound
from app.models.host import BaseHost
from app.subscription.adapters.render_config import read_active_balancers, read_hosts
from app.subscription.adapters.renderers import share
from app.subscription.adapters.renderers.links import StandardLinks
from app.subscription.adapters.renderers.xray import XrayConfiguration
from app.subscription.application.xray_balancers import XrayBalancer, select_xray_balancers
from tests.test_host_balancers import make_inbound


@pytest_asyncio.fixture
async def rendering(tmp_path, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'balancers.db').as_posix()}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    hosts = {}
    queries = []
    user = SimpleNamespace(
        uuid=uuid4(), status=SubscriptionStatus.active, inbounds=["vless-main"],
        proxy_settings=SimpleNamespace(dict=lambda: {
            "vless": {"id": "00000000-0000-4000-8000-000000000001"}, "unsupported": {"fixture": True},
        }),
    )

    @asynccontextmanager
    async def get_db():
        async with sessions() as db:
            yield db

    async def get_hosts():
        return hosts

    async def groups(*plans):
        async with sessions() as db:
            await db.execute(host_balancers.insert(), [
                {"id": identity, "name": label, "host_ids": member_ids, "strategy": "roundRobin",
                 "probe_interval": 60, "hide_members": hide, "is_disabled": disabled}
                for identity, label, member_ids, hide, disabled in plans
            ])
            await db.commit()
        queries.clear()

    def track(_connection, _cursor, statement, *_args):
        queries.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", track)
    monkeypatch.setattr("app.db.GetDB", get_db)
    monkeypatch.setattr("app.host_rendering.adapters.runtime.host_manager.get_hosts", get_hosts)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield user, hosts, groups, queries
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_balancer_only_hosts_never_become_standalone_connections(rendering):
    user, hosts, groups, _ = rendering
    hosts[1] = make_inbound("Internal", "internal.example")
    hosts[1].balancer_only = True
    hosts[2] = make_inbound("Public", "public.example")
    await groups((1, "Group", [1, 2], False, False))

    async def render(builder):
        return await share.process_inbounds_and_tags(
            user, {}, builder, read_balancers=read_active_balancers, read_hosts=read_hosts,
        )

    docs = json.loads(await render(XrayConfiguration()))
    assert [doc["remarks"] for doc in docs] == ["Group", "Public"]
    assert _member_addresses(docs[0]) == ["internal.example", "public.example"]
    links = await render(StandardLinks())
    assert "internal.example" not in links and "public.example" in links
    hosts[2].inbound_tag = "unauthorized"
    assert json.loads(await render(XrayConfiguration())) == []


@pytest.mark.parametrize("protocol", ["wireguard", "vless"])
def test_balancer_visibility_reaches_each_rendering_path(protocol):
    host = BaseHost(remark="Internal", inbound_tag="test", priority=1, balancer_only=True, address={"internal.example"})
    inbound = {"protocol": protocol, "port": 443, "listen_port": 51820, "pre_shared_key": ""}
    assert project_subscription_inbound(host, inbound, None, False).balancer_only


def _member_addresses(document):
    return [out["settings"]["vnext"][0]["address"] for out in document["outbounds"] if "-member-" in out["tag"]]


@pytest.mark.asyncio
async def test_only_emitted_groups_suppress_declared_ids_instead_of_just_serialized_members():
    visible = {1: "One", 2: "skip", 3: "Three", 5: "Five", 6: "Six", 9: "Nine"}
    groups = [
        XrayBalancer(2, "Emitted and hidden", (2, 3, 1, 7), "roundRobin", 60, True),
        XrayBalancer(4, "Not emitted", (1, 5), "random", 60, True),
        XrayBalancer(8, "Emitted without hiding", (9, 6), "roundRobin", 60, False),
        XrayBalancer(9, "Incomplete", (3, 7), "roundRobin", 60, True),
    ]
    calls = []

    async def prepare(host):
        return host if host != "skip" else None

    async def emit(balancer, members):
        calls.append((balancer.id, members))
        return balancer.id != 4

    assert await select_xray_balancers(groups, visible, prepare, emit) == {1, 2, 3, 7}
    assert calls == [(2, ["Three", "One"]), (4, ["One", "Five"]), (8, ["Nine", "Six"])]


@pytest.mark.asyncio
async def test_balancer_order_overlap_and_non_xray_formats_remain_stable(rendering):
    user, hosts, groups, queries = rendering
    for identity, remark in [(3, "Three"), (1, "One"), (2, "Two"), (4, "Four"), (5, "Expired")]:
        hosts[identity] = make_inbound(remark, f"host-{identity}.example")
    hosts[5].status = [SubscriptionStatus.expired]
    await groups(
        (8, "Overlap", [3, 2], False, False),
        (2, "Hidden members", [2, 1, 5], True, False),
        (15, "Not enough authorized hosts", [4, 5], True, False),
        (19, "Disabled", [1, 3], True, True),
    )
    xray = XrayConfiguration()
    result = json.loads(await share.process_inbounds_and_tags(user, {}, xray, read_balancers=read_active_balancers, read_hosts=read_hosts))
    assert [document["remarks"] for document in result] == ["Hidden members", "Overlap", "Three", "Four"]
    assert _member_addresses(result[0]) == ["host-2.example", "host-1.example"]
    assert _member_addresses(result[1]) == ["host-3.example", "host-2.example"]

    queries.clear()
    text = await share.process_inbounds_and_tags(user, {}, StandardLinks(), read_balancers=read_active_balancers, read_hosts=read_hosts)
    assert isinstance(text, str)
    assert [line.rsplit("#", 1)[-1] for line in text.splitlines()] == ["Three", "One", "Two", "Four"]
    assert not any("host_balancers" in query for query in queries)


@pytest.mark.asyncio
async def test_two_prepared_hosts_do_not_hide_fallback_when_only_one_serializes(rendering):
    user, hosts, groups, _ = rendering
    hosts[1] = make_inbound("Standalone", "valid.example")
    hosts[2] = make_inbound("Unsupported", "unsupported.example").model_copy(update={"protocol": "unsupported"})
    await groups((1, "Cannot render", [1, 2], True, False))
    xray = XrayConfiguration()
    documents = json.loads(await share.process_inbounds_and_tags(user, {}, xray, read_balancers=read_active_balancers, read_hosts=read_hosts))
    assert [document["remarks"] for document in documents] == ["Standalone"]


@pytest.mark.asyncio
async def test_exception_from_combined_renderer_preserves_fail_fast_behavior(rendering, monkeypatch):
    user, hosts, groups, _ = rendering
    hosts[1] = make_inbound("One", "one.example")
    hosts[2] = make_inbound("Two", "two.example")
    await groups((1, "Failure", [1, 2], True, False))

    def broken(**_):
        raise ValueError("fixture cannot serialize combined profile")

    xray = XrayConfiguration()
    monkeypatch.setattr(xray, "add_balancer", broken)
    with pytest.raises(ValueError, match="fixture cannot serialize combined profile"):
        await share.process_inbounds_and_tags(user, {}, xray, read_balancers=read_active_balancers, read_hosts=read_hosts)
