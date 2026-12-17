"""Allow only safe lifetime event metadata."""

EVENT_KINDS = frozenset({
    "connected", "disconnected", "approved", "revoked",
    "xray_result", "awg_result", "blazecore_result", "node_error", "desired_queued",
})
STATUSES = frozenset({
    "running", "stopped", "pending", "error", "requires_restart",
    "accepted", "connected", "disconnected",
})


def validate_event(kind: str, status: str | None, core_id: str | None, generation: int | None) -> None:
    if kind not in EVENT_KINDS or (status is not None and status not in STATUSES):
        raise ValueError("unsupported sanitized Node event")
    if core_id not in (None, "xray/default", "awg/default", "blazecore/default"):
        raise ValueError("unsupported Node event Core")
    if generation is not None and (generation < 0 or generation > 2_147_483_647):
        raise ValueError("invalid Node event generation")
