"""Common directional facts. Every byte belongs to exactly one source."""

from sqlalchemy import String, cast, null, select, union_all

from app.db.models import (
    node_agent_blazecore_peer_hours as peers,
    node_agent_blazecore_usage_hours as proxy,
    node_agent_xray_usage_hours as xray,
)


def _facts(table):
    peer = table.c.peer_id if table is peers else cast(null(), String(32))
    return select(table.c.node_uuid, table.c.subscription_uuid, table.c.bucket_start,
                  table.c.uplink, table.c.downlink, peer.label("peer_id"))


HOURS = union_all(_facts(xray), _facts(proxy), _facts(peers)).subquery("usage_hours")
