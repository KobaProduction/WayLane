"""Bounded private snapshots, independent from billing, heartbeats and operator logs."""

import json
from collections import OrderedDict
from datetime import datetime
from time import time
from typing import Literal

from pydantic import UUID4, BaseModel, ConfigDict, Field, IPvAnyAddress
from valkey.exceptions import ValkeyError

from app.core_runtime.domain.connection_history import HISTORY_SECONDS, observed
from app.db.panel_cache import panel_cache
from app.nats.node_presence import notify_node

CAPABILITY = "core.connections.v1"
_local: OrderedDict[str, dict] = OrderedDict()


class Subject(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subscription: UUID4


class XrayAddress(Subject):
    ip: IPvAnyAddress
    last_seen: int = Field(gt=0, lt=253402300800)


class BlazeSessions(Subject):
    inbound: str = Field(pattern=r"^[A-Za-z0-9_.-]{0,64}$")
    sessions: int = Field(ge=1, le=64)


class Access(Subject):
    ip: IPvAnyAddress
    network: Literal["tcp", "udp"]
    event: Literal["accepted", "rejected"]
    time: str = Field(pattern=r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$")

    def record(self):
        return {**self.model_dump(mode="json"), "at": datetime.fromisoformat(self.time).timestamp()}


class XrayReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    online: list[XrayAddress] | None = Field(default=None, max_length=4096)
    access: list[Access] = Field(max_length=128)


class BlazeReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    online: list[BlazeSessions] = Field(max_length=4096)


def cache_key(node, engine, generation):
    return f"waylane:connections:v1:{node}:{engine}:{generation}"


async def latest(key):
    cache = panel_cache.client
    if cache is not None:
        try:
            raw = await cache.get(key)
            return json.loads(raw) if raw else {}
        except (ValkeyError, OSError, ValueError):
            return {}
    item = _local.get(key, {})
    if item and item["at"] < time() - HISTORY_SECONDS:
        _local.pop(key, None)
        return {}
    return item


async def _store(key, snapshot):
    cache = panel_cache.client
    if cache is not None:
        await cache.set(key, json.dumps(snapshot, separators=(",", ":")), ex=HISTORY_SECONDS)
        return
    _local[key] = snapshot
    _local.move_to_end(key)
    while len(_local) > 128:
        _local.popitem(last=False)


async def receive(node, engine, generation, payload):
    if engine == "xray":
        report = XrayReport.model_validate(payload)
        access = [item.record() for item in report.access]
    else:
        report = BlazeReport.model_validate(payload)
        access = []
    online = None if report.online is None else [row.model_dump(mode="json") for row in report.online]
    key = cache_key(node, engine, generation)
    try:
        snapshot = observed(await latest(key), online, access, time())
        await _store(key, snapshot)
    except (ValkeyError, OSError):
        return
    await notify_node(node, "connections")
