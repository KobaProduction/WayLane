"""Database adapter for an acknowledged batch, inside the existing Node transaction."""

from collections import defaultdict

from sqlalchemy import bindparam, delete, insert, select, update

from app.blazecore_peer_usage.domain import peer_delta
from app.db.models import (
    Subscription,
    node_agent_blazecore_peer_cursors as cursors,
    node_agent_blazecore_peer_rebase as pending,
    node_agent_blazecore_profiles as profiles,
)


async def _configuration(store):
    return await store.db.scalar(select(profiles.c.source_config_id).where(
        profiles.c.node_uuid == store.node, profiles.c.generation == store.generation,
        profiles.c.status == "applied", profiles.c.epoch == store.epoch,
        profiles.c.native_generation == store.observation["runtime_generation"],
        profiles.c.revision == profiles.c.applied_revision,
        profiles.c.revision == int(store.observation["peer_revision"]),
    ).with_for_update())


async def _previous(store):
    rows = (await store.db.execute(select(cursors).where(
        cursors.c.node_uuid == store.node, cursors.c.epoch == store.epoch,
        cursors.c.detail_id.in_([s.detail for s in store.peer_samples]),
    ))).mappings()
    return {row["detail_id"]: row for row in rows}


async def _save(store, fresh, changed):
    if fresh:
        await store.db.execute(insert(cursors), fresh)
    if changed:
        stmt = update(cursors).where(
            cursors.c.node_uuid == store.node, cursors.c.epoch == store.epoch,
            cursors.c.detail_id == bindparam("detail"),
        ).values(uplink=bindparam("up"), downlink=bindparam("down"), billing_ready=bindparam("ready"))
        await store.db.execute(stmt, changed)


async def _advance(store, now, rebase):
    previous = await _previous(store)
    fresh, changed, totals = [], [], defaultdict(lambda: [0, 0])
    for sample in store.peer_samples:
        before = previous.get(sample.detail)
        enabled = sample.binding.expires > now.timestamp()
        delta = peer_delta(sample, before, enabled, rebase=rebase)
        if delta is None:
            continue
        if before is None:
            fresh.append({"node_uuid": store.node, "epoch": store.epoch, "detail_id": sample.detail, "peer_id": sample.peer,
                          "uplink": str(sample.up), "downlink": str(sample.down), "billing_ready": enabled})
        else:
            changed.append({"detail": sample.detail, "up": str(sample.up), "down": str(sample.down), "ready": enabled})
        if sum(delta):
            key = sample.peer, sample.binding
            totals[key][0] += delta[0]
            totals[key][1] += delta[1]
    await _save(store, fresh, changed)
    return totals


async def apply_peer_usage(store, now):
    config_id = await _configuration(store)
    if not config_id:
        return
    result = await store.db.execute(delete(pending).where(pending.c.node_uuid == store.node))
    rebase = result.rowcount == 1
    deltas = await _advance(store, now, rebase)
    if not deltas:
        return
    subjects = {binding.subject for _, binding in deltas}
    existing = set(await store.db.scalars(select(Subscription.uuid).where(Subscription.uuid.in_(subjects))))
    admitted = {key: pair for key, pair in deltas.items() if key[1].subject in existing}
    charges = defaultdict(int)
    for (_, binding), (up, down) in admitted.items():
        charges[binding.subject] += up + down
    await store.record_peer_hours(config_id, now, admitted)
    for subject, charge in charges.items():
        if await store.charge(subject, charge, now):
            await store.request_reconcile()
