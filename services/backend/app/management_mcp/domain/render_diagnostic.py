"""Safe metadata from a synthetic client-formatter preview, not subscriber readiness."""

from dataclasses import dataclass
from typing import Literal

from .inspection import AdmissionOutcome, NodeStatus

type PreviewFormat = Literal["xray", "sing_box"]
type FormatOutcome = Literal["passed", "failed", "skipped_local_denial"]


@dataclass(frozen=True)
class RenderDiagnosticReport:
    format: PreviewFormat
    media_type: Literal["application/json"]
    rendering: FormatOutcome
    local_admission: AdmissionOutcome
    node_status: NodeStatus
    node_heartbeat_fresh: bool
    node_advertises_xray: bool
    mode: Literal["synthetic_render_preview"] = "synthetic_render_preview"
    assignment_verified: Literal[False] = False
    live_verified: Literal[False] = False
