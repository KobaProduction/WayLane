"""Assemble eligible Xray subscription balancers before suppressing their source entries."""

from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class XrayBalancer:
    id: int
    name: str
    member_ids: tuple[int, ...]
    strategy: str
    probe_interval: int
    hide_members: bool


def balancer_targets(
    balancers: Sequence[XrayBalancer], tunnels: set[int], alternatives: set[int],
) -> tuple[set[int], bool]:
    """A tunnel-dependent group cannot serve as its own fallback."""
    members, fallback = set(), False
    for group in balancers:
        routes = tunnels.intersection(group.member_ids)
        other = alternatives.intersection(group.member_ids)
        if len(routes) + len(other) >= 2:
            members.update(routes)
        fallback |= len(other) >= 2
    return members, fallback


async def _eligible_members[Host, Member](
    host_ids: Sequence[int], visible: Mapping[int, Host], prepare: Callable[[Host], Awaitable[Member | None]],
) -> list[Member]:
    members = []
    for host_id in host_ids:
        host = visible.get(host_id)
        if host is not None and (member := await prepare(host)) is not None:
            members.append(member)
    return members


async def select_xray_balancers[Host, Member](
    balancers: Sequence[XrayBalancer],
    visible: Mapping[int, Host],
    prepare: Callable[[Host], Awaitable[Member | None]],
    emit: Callable[[XrayBalancer, list[Member]], Awaitable[bool]],
) -> set[int]:
    """Suppress declared members only after one reportable combined profile was emitted."""
    suppressed = set()
    for balancer in balancers:
        members = await _eligible_members(balancer.member_ids, visible, prepare)
        if len(members) >= 2 and await emit(balancer, members) and balancer.hide_members:
            suppressed.update(balancer.member_ids)
    return suppressed
