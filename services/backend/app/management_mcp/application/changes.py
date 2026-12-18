"""Application checks exact grants before previewing a revision. Nothing can apply a proposal."""

import hashlib
import json
import logging
from dataclasses import asdict

from ..domain.access import AccessDenied, Principal
from ..domain.changes import (
    AssignmentChange,
    AssignmentDiff,
    GraceChange,
    StageConflict,
    review_fingerprint,
    review_metadata,
)
from ..ports.changes import ChangePreview

logger = logging.getLogger("waylane.management_mcp.stage")


def _identity(actor: Principal) -> tuple[str, str, str]:
    return actor.issuer, actor.subject, actor.client_id


def _audit(actor: Principal, action: str, request: GraceChange | AssignmentChange, outcome: str) -> None:
    alias = hashlib.sha256(json.dumps(_identity(actor), separators=(",", ":")).encode()).hexdigest()
    node = request.node_uuid if isinstance(request, AssignmentChange) else None
    logger.info("MCP actor=%s action=%s config=%s node=%s revision=%s approval=none outcome=%s",
                alias, action, request.config_id, node, request.expected_revision, outcome)


def _review(actor: Principal, data: dict) -> dict:
    return {**data, "review_fingerprint": review_fingerprint(_identity(actor), data)}


async def stage_reload_grace(reader: ChangePreview, actor: Principal, request: GraceChange, now: int) -> dict:
    action = "stage_blazecore_reload_grace"
    try:
        actor.require("stage", "core", f"blazecore:{request.config_id}")
        before, after = await reader.grace(request)
    except AccessDenied:
        _audit(actor, action, request, "denied")
        raise
    except Exception:
        _audit(actor, action, request, "blocked")
        raise
    result = {**review_metadata(now, request.config_id, request.expected_revision), "action": action,
              "preflight": "editor_validation_only", "current": asdict(before), "proposed": asdict(after),
              "changed": before != after, "field": "reload_grace_secs",
              "operator_handoff": "Open the saved BlazeCore document at the exact revision and review Runtime Settings."}
    _audit(actor, action, request, "proposal")
    return _review(actor, result)


async def _preview_assignment(reader: ChangePreview, request: AssignmentChange) -> AssignmentDiff:
    candidate = await reader.assignment_candidate(request)
    facts = candidate.facts
    facts.require_revisions(request)
    if not candidate.is_modern_document():
        raise StageConflict("Only saved modern BlazeCore documents are supported")
    diff = facts.diff(request.config_id)
    await candidate.validate(request.expected_profile_revision)
    return diff


async def stage_assignment(reader: ChangePreview, actor: Principal, request: AssignmentChange, now: int) -> dict:
    action = "stage_blazecore_assignment"
    try:
        actor.require("stage", "core", f"blazecore:{request.config_id}")
        actor.require("stage", "node", str(request.node_uuid))
        diff = await _preview_assignment(reader, request)
    except AccessDenied:
        _audit(actor, action, request, "denied")
        raise
    except Exception:
        _audit(actor, action, request, "blocked")
        raise
    result = {**review_metadata(now, request.config_id, request.expected_revision), "action": action,
              "node_uuid": str(request.node_uuid), "expected_generation": request.expected_generation,
              "expected_profile_revision": request.expected_profile_revision,
              "current_config": diff.current_config,
              "current_config_revision": diff.current_config_revision,
              "preflight": "offline_candidate_only", "node_preflight_required": True,
              "operator_handoff": "Open the saved configuration and run the checked Hot Swap preview in the operator panel."}
    _audit(actor, action, request, "proposal")
    return _review(actor, result)
