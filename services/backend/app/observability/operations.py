"""Bounded operational events from existing Backend control flows.

No subscription identity, machine hostname, IP, payload or exception text is
exported. Node references are derived from canonical infrastructure UUIDs.
"""
import hashlib
import logging
from uuid import UUID

LOGGER_NAME = "waylane.operations"
_STATES = frozenset({"pending", "running", "stopped", "error", "requires_restart", "unconfigured", "unknown"})
_EVENTS = {
    "backend.telemetry.ready": {"schema_version": int},
    "subscription.reconcile": {"outcome": frozenset({"queued", "no_target", "failed"}),
                               "target_nodes": int, "duration_ms": int},
    "node.xray.admission": {"managed_inbounds": int, "client_bindings": int,
                            "candidate_bindings": int},
    "node.wss": {"outcome": frozenset({"connected", "disconnected", "rejected", "protocol_error", "publisher_error"})},
    "node.heartbeat": {"stats_readonly": bool, "xray_supported": bool},
    "node.xray.state": {"desired_generation": int, "applied_generation": int, "runtime_status": _STATES},
    "node.core.result": {"core": frozenset({"xray", "awg"}), "generation": int,
                         "outcome": frozenset({"running", "stopped", "error", "requires_restart", "stale"})},
    "node.xray.delivery": {"generation": int, "outcome": frozenset({"queued", "prepare_failed"})},
    "node.xray.usage": {"updated": int, "ignored": int, "billing": bool,
                        "billed_bytes": int, "observed_uplink_bytes": int, "observed_downlink_bytes": int},
    "subscription.core_admission": {"outcome": frozenset({"allowed", "denied", "unavailable", "standalone",
                                                           "misconfigured", "transport_error", "unexpected_status"}),
                                     "response_status": int, "duration_ms": int},
}


def safe_fields(event: str, values: dict) -> dict:
    """Whitelist fields and exact primitive types; do not stringify input."""
    result = {}
    for key, rule in _EVENTS.get(event, {}).items():
        value = values.get(key)
        if rule is bool:
            valid = type(value) is bool
        elif rule is int:
            valid = type(value) is int and 0 <= value <= 2**63 - 1
        else:
            valid = isinstance(value, str) and value in rule
        if valid:
            result[key] = value
    return result


def event_record(event: str, *, node_uuid: str | None = None, **fields) -> logging.LogRecord | None:
    if event not in _EVENTS:
        return None
    record = logging.LogRecord(LOGGER_NAME, logging.INFO, "", 0, event, (), None)
    record.__dict__.update(safe_fields(event, fields))
    if node_uuid is not None:
        try:
            identity = UUID(node_uuid)
        except (ValueError, TypeError, AttributeError):
            return record
        record.node_ref = hashlib.sha256(identity.bytes).hexdigest()[:16]
    return record


def emit(event: str, *, node_uuid: str | None = None, **fields) -> None:
    """Best-effort export via the existing bounded OTLP log processor."""
    try:
        from app.observability.runtime import emit_operation_record

        record = event_record(event, node_uuid=node_uuid, **fields)
        if record is not None:
            emit_operation_record(record)
    except Exception:
        # Observability must not change admission, WSS or accounting outcomes.
        return
