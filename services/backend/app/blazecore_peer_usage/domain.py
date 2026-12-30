"""Panel-issued identities for managed tunnels. A device can own multiple peers."""

from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True, slots=True)
class PeerBinding:
    subject: UUID
    device: str
    inbound: str
    expires: int
    site_revision: int | None = None


@dataclass(frozen=True, slots=True)
class PeerReceipt:
    sync_id: str
    generation: int
    epoch: str
    runtime: str
    revision: str
    active: dict[str, PeerBinding]
    retired: dict[str, PeerBinding]

    @classmethod
    def issued(cls, sync_id, generation, epoch, runtime, revision, grants, previous, now: int):
        active = {
            g["peer_id"]: PeerBinding(UUID(g["subject_id"]), g["device_id"], g["inbound"], g["expires_at"],
                                      g.get("site", {}).get("revision"))
            for g in grants
        }
        retired = {}
        if previous and (previous.generation, previous.epoch, previous.runtime, previous.revision) == (
            generation, epoch, runtime, revision,
        ):
            known = previous.retired | previous.active
            retired = {k: v for k, v in known.items() if k not in active and v.expires > now}
        return cls(sync_id, generation, epoch, runtime, revision, active, retired)

    def confirmed_sites(self) -> dict[str, tuple[int, int]]:
        return {b.device: (b.site_revision, b.expires) for b in self.active.values() if b.site_revision is not None}

    def matches(self, generation, epoch, runtime, revision, sync_id):
        return (generation, epoch, runtime, revision, sync_id) == (
            self.generation, self.epoch, self.runtime, self.revision, self.sync_id,
        )


@dataclass(frozen=True, slots=True)
class PeerSample:
    peer: str
    detail: str
    binding: PeerBinding
    up: int
    down: int


def confirmed_samples(receipt, generation, report) -> tuple[PeerSample, ...] | None:
    """None means no verified snapshot. An empty snapshot can establish a baseline."""
    if not receipt or report.peer_usage is None or not receipt.matches(
        generation, str(report.epoch), report.runtime_generation, report.peer_profile_revision, str(report.peer_sync_id),
    ):
        return None
    result = []
    for peer, detail, up, down in report.peer_usage:
        binding = receipt.active.get(peer) or receipt.retired.get(peer)
        if binding:
            result.append(PeerSample(peer, detail, binding, int(up), int(down)))
    return tuple(result)


def peer_delta(sample: PeerSample, previous, enabled, *, rebase: bool):
    """Core emits a series only after its first packet. An unseen series starts at zero."""
    if previous is None:
        return (sample.up, sample.down) if enabled and not rebase else (0, 0)
    if previous["peer_id"] != sample.peer:
        return None
    up, down = sample.up - int(previous["uplink"]), sample.down - int(previous["downlink"])
    if min(up, down) < 0 or (not up + down and previous["billing_ready"] == enabled):
        return None
    return (up, down) if enabled and previous["billing_ready"] else (0, 0)
